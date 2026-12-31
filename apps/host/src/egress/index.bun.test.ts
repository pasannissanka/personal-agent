import { afterEach, describe, expect, it } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { type AddressInfo, createServer as createNet, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { redact } from "@hn/log";
import type { DataClass, ModelTier } from "@hn/spec-schema";
import { FakeClock } from "@hn/testkit";
import { validate } from "@hn/validate";
import { openStore, type Store } from "../store/index";
import { localDial } from "./dial";
import { Egress, EgressError, type EgressOptions, MAX_BODY_BYTES, type Outbound } from "./index";

type Json = Record<string, unknown>;
const SECRET = "synthetic-bearer-value";
const MARKER = "synthetic-body-marker";
const RUN = "synthetic-handle";
const FIXTURES = join(import.meta.dir, "../../../../specs/fixtures/model-routing/v0/valid");
const fixture = (name: string): Json =>
  JSON.parse(readFileSync(join(FIXTURES, `${name}.json`), "utf8"));
const routing = (edit: (file: Json & { jobs: Record<string, Json> }) => void) => {
  const file = fixture("active") as Json & { jobs: Record<string, Json> };
  edit(file);
  expect(validate("model-routing", file).ok).toBe(true);
  return file;
};

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const undo of cleanup.splice(0).reverse()) undo();
});

async function server(status = 200, headers: Record<string, string> = {}) {
  const seen: { url: string | undefined; headers: Json; body: string }[] = [];
  const http = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    seen.push({ url: req.url, headers: req.headers, body: Buffer.concat(chunks).toString() });
    res.writeHead(status, { "content-type": "application/json", ...headers }).end('{"ok":1}');
  });
  await new Promise<void>((done) => http.listen(0, "127.0.0.1", done));
  cleanup.push(() => {
    http.closeAllConnections();
    http.close();
  });
  return { port: (http.address() as AddressInfo).port, seen };
}

interface Setup extends Partial<EgressOptions> {
  file?: Json | string | null | undefined;
  tier?: ModelTier;
  mark?: DataClass;
  reply?: (request: Outbound) => Response | Promise<Response>;
}

async function setup({ file, tier = "small", mark = "shareable", reply, ...over }: Setup = {}) {
  const dir = mkdtempSync(join(tmpdir(), "hn-egress-"));
  const platform = { databaseKey: async () => redact(new Uint8Array(32).fill(7)) };
  const store: Store = await openStore({ path: join(dir, "node.db"), platform });
  cleanup.push(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const routingFile = join(dir, "model-routing.json");
  if (file !== null) {
    const content = file ?? fixture("active");
    writeFileSync(routingFile, typeof content === "string" ? content : JSON.stringify(content));
  }
  const rows = () => store.all("SELECT * FROM egress_log ORDER BY seq");
  const dialled: Outbound[] = [];
  const rowsAtDial: number[] = [];
  const faults: unknown[] = [];
  const clock = new FakeClock();
  const egress = new Egress({
    store,
    routingFile,
    providers: new Map([
      ["example-cloud", { url: "https://api.example.com/v1", secretRef: "vault:provider" }],
    ]),
    mcpServers: new Map([
      ["notes", { url: "https://mcp.example.com:8443/rpc", secretRef: "vault:notes" }],
    ]),
    secret: () => redact(SECRET),
    now: () => clock.now(),
    onFault: (error) => faults.push(error),
    dialRemote: async (request) => {
      dialled.push(request);
      rowsAtDial.push(rows().length);
      return reply ? reply(request) : Response.json({ ok: 1 });
    },
    ...over,
  });
  const live = { mark, known: true, mayCall: true };
  /** What `begin` was asked and told: isPaid, the audit rows at that moment, and each charge in USD. */
  const begun: boolean[] = [];
  const rowsAtBegin: number[] = [];
  const charges: number[] = [];
  const begin = (isPaid: boolean) => {
    begun.push(isPaid);
    // The store can be closed by the test.
    try {
      rowsAtBegin.push(rows().length);
    } catch {}
    return live.mayCall ? (usd: number) => void charges.push(usd) : undefined;
  };
  const child = {
    run: (handle: string) =>
      handle === RUN && live.known
        ? { id: "run-synthetic", tier, mark: live.mark, begin }
        : undefined,
  };
  interface Call {
    job?: string | null;
    as?: string | null;
    handle?: string | null;
    body?: unknown;
    path?: string;
    method?: string;
    headers?: Record<string, string>;
    signal?: AbortSignal | null;
  }
  const llm = ({ job = "main_agent", as = "small", handle = RUN, ...call }: Call = {}) => {
    const headers = new Headers({ "content-type": "application/json", ...call.headers });
    if (job !== null) headers.set("x-hn-job", job);
    if (as !== null) headers.set("x-hn-tier", as);
    if (handle !== null) headers.set("x-hn-run", handle);
    const { method = "POST", path = "/llm/v1/chat/completions", signal = null } = call;
    const body = call.body ?? { messages: [{ role: "user", content: MARKER }] };
    const isReady = typeof body === "string" || body instanceof ReadableStream;
    const text = isReady ? body : JSON.stringify(body);
    const init = { method, headers, signal, body: method === "GET" ? undefined : text };
    return egress.llm(new Request(`http://host.test${path}`, init), child);
  };
  const mcp = (path = "/mcp/notes", init: RequestInit = { method: "POST", body: MARKER }) =>
    egress.mcp(new Request(`http://host.test${path}`, init), "run-mcp");
  const sent = (at = 0): Json => JSON.parse(new TextDecoder().decode(dialled[at]?.body));
  const meter = { begun, rowsAtBegin, charges };
  const seen = { dialled, rowsAtDial, rows, sent, faults };
  return { egress, llm, mcp, ...seen, store, clock, live, ...meter };
}

it("C-03 the entry gives no way to send without the audit log", async () => {
  const names = Object.keys(await import("./index")).sort();
  const aboutNames = ["isKeyFor", "isProviderAddress", "isSetupKey", "keyRefFor"];
  const readers = ["isMorePrivate", "loadProviders", "providersIn", "routeOf"];
  const all = ["Egress", "EgressError", "MAX_BODY_BYTES", ...aboutNames, ...readers];
  expect(names).toEqual(all.sort());
});

describe("Egress.routing", () => {
  it.each(["active", "draft"])("is the validated %s routing of the file", async (name) => {
    const node = await setup({ file: fixture(name) });
    expect(node.egress.routing as unknown).toEqual(fixture(name));
  });

  it.each<[string, Json | string | null]>([
    ["missing", null],
    ["not JSON", "{"],
    ["invalid", { status: "active" }],
  ])("is undefined when the file is %s", async (_, file) => {
    const node = await setup({ file });
    expect("routing" in node.egress).toBe(true);
    expect(node.egress.routing).toBeUndefined();
  });
});

const status = async (response: Promise<Response>) => {
  const got = await response;
  await got.text();
  return got.status;
};

describe("Egress.llm: who may call what", () => {
  it.each([
    ["another path", { path: "/llm/v1/models" }, 404],
    ["a longer path", { path: "/llm/v1/chat/completions/x" }, 404],
    ["a wrong method", { method: "GET" }, 405],
    ["no run (C-09, C-10)", { handle: null }, 403],
    ["a foreign run (C-09, C-10)", { handle: "other-handle" }, 403],
    ["no job", { job: null }, 403],
    ["an unknown job", { job: "unknown_job" }, 403],
    ["the job constructor", { job: "constructor" }, 403],
    ["the job __proto__", { job: "__proto__" }, 403],
    ["no tier", { as: null }, 403],
    ["the tier inherit", { as: "inherit" }, 403],
    ["an unknown tier", { as: "constructor" }, 403],
    ["a tier the job may not use", { job: "reader_text", as: "small" }, 403],
  ])("refuses %s", async (_, call, expected) => {
    const node = await setup();
    expect(await status(node.llm(call))).toBe(expected);
    expect(node.dialled).toHaveLength(0);
    expect(node.rows()).toHaveLength(0);
  });

  it.each(["small", "large"])("lets main_agent use %s", async (as) => {
    const node = await setup();
    expect(await status(node.llm({ as }))).toBe(200);
    expect(node.sent().model).toBe(`example-${as}`);
  });

  it.each<[ModelTier, string, number]>([
    ["small", "small", 200],
    ["small", "large", 403],
    ["inherit", "small", 403],
  ])("an inherit job in a %s run asking for %s gets %i", async (tier, as, expected) => {
    const node = await setup({ tier });
    expect(await status(node.llm({ job: "compaction", as }))).toBe(expected);
  });

  it.each<[string, Json | string | null]>([
    ["missing", null],
    ["not JSON", "{"],
    ["invalid", { status: "active" }],
  ])("a routing file that is %s closes every tier", async (_, file) => {
    const local = await server();
    const node = await setup({ file, llamaServerPort: local.port });
    expect(await status(node.llm())).toBe(403);
    expect(await status(node.llm({ job: "reader_text", as: "local" }))).toBe(403);
    expect(node.dialled).toHaveLength(0);
    expect(local.seen).toHaveLength(0);
  });

  it("a draft closes cloud tiers only, and the job picks the model kind", async () => {
    const local = await server();
    const closed = await setup({ file: routing((f) => Object.assign(f, { status: "draft" })) });
    expect(await status(closed.llm())).toBe(403);
    expect(closed.dialled).toHaveLength(0);
    const node = await setup({ file: fixture("draft"), llamaServerPort: local.port });
    expect(await status(node.llm({ job: "reader_text", as: "local" }))).toBe(200);
    expect(await status(node.llm({ as: "local" }))).toBe(200);
    const models = local.seen.map((r) => JSON.parse(r.body).model);
    expect(models).toEqual(["example-vision", "example-text"]);
  });

  const narrow = () =>
    routing((f) => Object.assign(f.jobs.main_agent as Json, { maxDataClass: "shareable" }));
  it.each<[string, string, DataClass, number, Json?]>([
    ["main_agent", "small", "local_only", 403],
    ["main_agent", "small", "pseudonymizable", 200],
    ["main_agent", "local", "local_only", 403],
    ["main_agent", "small", "pseudonymizable", 403, narrow()],
    ["main_agent", "small", "shareable", 200, narrow()],
    ["reader_text", "local", "local_only", 200],
    ["compaction", "small", "local_only", 403],
  ])("C-04 taint blocks egress above clearance: %s on %s with %s gets %i", async (...row) => {
    const [job, as, mark, expected, file] = row;
    const local = await server();
    const node = await setup({ file, mark, llamaServerPort: local.port });
    expect(await status(node.llm({ job, as }))).toBe(expected);
    if (expected === 403) expect(node.dialled.length + local.seen.length).toBe(0);
  });
});

const ask = { role: "user", content: "a" };
const chat = (over: Json = {}) => ({ messages: [ask], ...over });
const fn = (parameters: unknown) => ({ type: "function", function: { name: "query", parameters } });
const image = (url: string) => ({ type: "image_url", image_url: { url } });
const says = (...content: unknown[]) => ({ messages: [{ role: "user", content }] });
const called = (type?: string) => ({
  role: "assistant",
  tool_calls: [{ id: "c1", ...(type && { type }), function: { name: "query", arguments: "{}" } }],
});
const schema = (s: unknown) => ({ type: "json_schema", json_schema: { name: "out", schema: s } });
const remoteRef = { properties: { a: { $ref: "https://example.com/s.json" } } };
const nested = `${'{"a":'.repeat(200_000)}1${"}".repeat(200_000)}`;
const growing = `[${"1e20,".repeat(400_000)}1]`;
/** A body whose tool parameters are this JSON text. */
const raw = (parameters: string) =>
  JSON.stringify(chat({ tools: [fn("@")] })).replace('"@"', parameters);

const PNG = "data:image/png;base64,AA==";
const REFUSED: [string, unknown][] = [
  ["a text that is no string", says({ type: "text", text: { url: "https://example.com" } })],
  ["an unknown role", { messages: [{ role: "critic", content: "a" }] }],
  ["a tool_call of another type", { messages: [called("custom")] }],
  ["a tool_call without a type", { messages: [called()] }],
  ["a tool without a type", chat({ tools: [{ function: { name: "query" } }] })],
  ["tool_choice any", chat({ tool_choice: "any" })],
  ["tool_choice of another type", chat({ tool_choice: { type: "allowed_tools" } })],
  ["tool_choice without a name", chat({ tool_choice: { type: "function", function: {} } })],
  ["an svg image", says(image("data:image/svg+xml;base64,AA=="))],
  ["an image that is not base64", says(image("data:image/png,AA"))],
  ["without messages", { temperature: 0 }],
  ["temperature hot", chat({ temperature: "hot" })],
  ["stream yes", chat({ stream: "yes" })],
  ["max_tokens as text", chat({ max_tokens: "10" })],
  ["a remote $ref in parameters", chat({ tools: [fn(remoteRef)] })],
  ["a relative $ref in parameters", chat({ tools: [fn({ items: [{ $ref: "other.json" }] })] })],
  ["a remote $ref in a response schema", chat({ response_format: schema(remoteRef) })],
  ...["$ref", "$dynamicRef"].flatMap((key): [string, unknown][] => [
    [`an array ${key}`, chat({ tools: [fn({ [key]: ["https://example.com/s.json"] })] })],
    [`a number ${key}`, chat({ tools: [fn({ properties: { a: { [key]: 1 } } })] })],
  ]),
  ["an unknown image detail", says({ type: "image_url", image_url: { url: PNG, detail: "max" } })],
  ["nested too deeply", raw(nested)],
  ["too large once rebuilt", raw(`{"enum":${growing}}`)],
];

/** A tool's parameters and a response schema with `$schema` and `$id` at every level, or without them. */
const identified = (ids: Json) => {
  const s = {
    ...ids,
    properties: { $id: { type: "string" }, $schema: { type: "string" }, a: { ...ids, enum: [1] } },
    anyOf: [{ ...ids, type: "object" }],
  };
  return chat({ tools: [fn(s)], response_format: schema(s) });
};

const url = { url: "https://example.com" };
const call = { id: "c1", type: "function", function: { name: "query", arguments: "{}" } };
const DROPPED: [string, Json, Json][] = [
  [
    "$schema and $id in schemas",
    identified({ $schema: "https://example.com/draft", $id: "https://example.com/s" }),
    identified({}),
  ],
  ["a message", { messages: [{ ...ask, images: [url], attachments: [url], audio: url }] }, chat()],
  [
    "a text part",
    says({ type: "text", text: "a", image_url: url }),
    says({ type: "text", text: "a" }),
  ],
  ["a tool", chat({ tools: [{ ...fn({}), server_url: url.url }] }), chat({ tools: [fn({})] })],
  [
    "a tool's function",
    chat({ tools: [{ type: "function", function: { ...fn({}).function, server_url: url.url } }] }),
    chat({ tools: [fn({})] }),
  ],
  [
    "a tool_call's function",
    {
      messages: [
        { role: "assistant", tool_calls: [{ ...call, function: { ...call.function, ...url } }] },
      ],
    },
    { messages: [{ role: "assistant", tool_calls: [call] }] },
  ],
  [
    "response_format",
    chat({ response_format: { type: "text", ...url } }),
    chat({ response_format: { type: "text" } }),
  ],
  [
    "stream_options",
    chat({ stream_options: { include_usage: true, ...url } }),
    chat({ stream_options: { include_usage: true } }),
  ],
];

const local$ref = { $defs: { x: { type: "string" } }, properties: { a: { $ref: "#/$defs/x" } } };
const KEPT: [string, Json][] = [
  [
    "every part of a conversation",
    {
      messages: [
        { role: "system", content: "a" },
        { role: "developer", content: "a", name: "persona" },
        { role: "assistant", content: null, refusal: "no", tool_calls: [call] },
        { role: "tool", content: "a", tool_call_id: "c1" },
      ],
      tools: [
        { type: "function", function: { ...fn({}).function, description: "d", strict: true } },
      ],
      tool_choice: { type: "function", function: { name: "query" } },
      stream: true,
      stream_options: { include_usage: true },
    },
  ],
  ...["png", "jpeg", "gif", "webp"].map((kind): [string, Json] => [
    `a ${kind} image`,
    says({
      type: "image_url",
      image_url: { url: `data:image/${kind};base64,AA==`, detail: "low" },
    }),
  ]),
  ["tool_choice none", chat({ tool_choice: "none" })],
  ["tool_choice required", chat({ tool_choice: "required" })],
  ["a local $ref", chat({ tools: [fn(local$ref)], response_format: schema(local$ref) })],
  ["a property named $ref", chat({ tools: [fn({ properties: { $ref: { type: "string" } } })] })],
  ["a text response_format", chat({ response_format: { type: "text" } })],
];

describe("Egress.llm: what goes out", () => {
  it.each(DROPPED)("drops unknown keys of %s", async (_, body, expected) => {
    const node = await setup();
    expect(await status(node.llm({ body }))).toBe(200);
    expect(node.sent()).toEqual({ ...expected, model: "example-small" });
  });

  it.each(KEPT)("keeps %s", async (_, body) => {
    const node = await setup();
    expect(await status(node.llm({ body }))).toBe(200);
    expect(node.sent()).toEqual({ ...body, model: "example-small" });
  });

  it.each<[string, (live: { mark: DataClass; known: boolean }) => void]>([
    ["C-04 the run's mark rises", (live) => Object.assign(live, { mark: "local_only" })],
    ["C-10 the handle stops standing for a run", (live) => Object.assign(live, { known: false })],
  ])("%s while the body is on its way: nothing is dialled", async (_, change) => {
    const node = await setup();
    const pipe = new TransformStream<Uint8Array, Uint8Array>();
    const writer = pipe.writable.getWriter();
    const response = node.llm({ body: pipe.readable });
    change(node.live);
    void writer.write(
      new TextEncoder().encode(JSON.stringify(says({ type: "text", text: MARKER }))),
    );
    void writer.close();
    expect(await status(response)).toBe(403);
    expect(node.dialled).toHaveLength(0);
    expect(node.rows()).toHaveLength(0);
  });
  it.each<[string, unknown, number]>([
    ["not JSON", "{", 400],
    ["an array", "[1]", 400],
    ["null", "null", 400],
    ["a string", '"x"', 400],
    ["too large", " ".repeat(MAX_BODY_BYTES + 1), 413],
    ["a tool that is no function", { messages: [], tools: [{ type: "web_search" }] }, 400],
    ...[
      { type: "image_url", image_url: { url: "https://images.example.com/a.png" } },
      { type: "image_url", image_url: { url: "http://images.example.com/a.png" } },
      { type: "file", file: { file_id: "synthetic" } },
      { type: "input_audio", input_audio: { data: "AA==" } },
    ].map((part): [string, unknown, number] => [
      `the content part ${JSON.stringify(part)}`,
      { messages: [{ role: "user", content: [part] }] },
      400,
    ]),
    ...REFUSED.map(([name, body]): [string, unknown, number] => [name, body, 400]),
  ])("refuses a body that is %s", async (_, body, expected) => {
    const node = await setup();
    expect(await status(node.llm({ body }))).toBe(expected);
    expect(node.dialled).toHaveLength(0);
    expect(node.rows()).toHaveLength(0);
  });

  it("takes a body of exactly the largest size", async () => {
    const node = await setup();
    const body = '{"messages":[]}'.padEnd(MAX_BODY_BYTES, " ");
    expect(await status(node.llm({ body }))).toBe(200);
  });

  it("keeps known chat fields, drops the others and sets the model", async () => {
    const content = [
      { type: "text", text: "a" },
      { type: "refusal", refusal: "b" },
      { type: "image_url", image_url: { url: "data:image/png;base64,AA==" } },
    ];
    const kept = {
      messages: [{ role: "user", content }],
      tools: [{ type: "function", function: { name: "query", parameters: {} } }],
      tool_choice: "auto",
      temperature: 0,
      stream: false,
      response_format: { type: "json_object" },
    };
    const dropped = { store: true, metadata: {}, web_search_options: {}, user: "persona" };
    const node = await setup();
    const body = { ...kept, ...dropped, model: "cloud:other" };
    expect(await status(node.llm({ body }))).toBe(200);
    expect(node.sent()).toEqual({ ...kept, model: "example-small" });
  });

  it.each<[boolean, string]>([
    [false, "application/json"],
    [true, "text/event-stream"],
  ])(
    "C-21 calls the provider with its own headers and token, stream %s",
    async (stream, accept) => {
      const node = await setup();
      const headers = {
        accept: "text/xml",
        "content-type": "text/plain",
        cookie: "a=b",
        authorization: "caller-value",
      };
      expect(await status(node.llm({ headers, body: chat({ stream }) }))).toBe(200);
      expect(node.dialled[0]?.method).toBe("POST");
      expect(node.dialled[0]?.url.href).toBe("https://api.example.com/v1/chat/completions");
      const out = Object.fromEntries(new Headers(node.dialled[0]?.headers));
      expect(out).toEqual({
        accept,
        authorization: `Bearer ${SECRET}`,
        "content-type": "application/json",
      });
    },
  );

  it.each<[string, Partial<EgressOptions>]>([
    ["a provider that is not configured", { providers: new Map() }],
    ["a token that the vault lacks", { secret: () => undefined }],
  ])("refuses %s", async (_, over) => {
    const node = await setup(over);
    expect(await status(node.llm())).toBe(403);
    expect(node.dialled).toHaveLength(0);
  });

  it("C-04 sends the local tier to the host's llama-server, never to the routing's endpoint", async () => {
    const llama = await server();
    const other = await server();
    const file = fixture("active") as { tiers: { local: Json } };
    file.tiers.local.endpoint = `http://127.0.0.1:${other.port}/v1`;
    const node = await setup({ file: file as unknown as Json, llamaServerPort: llama.port });
    const headers = { authorization: "caller-value" };
    expect(await status(node.llm({ as: "local", headers }))).toBe(200);
    expect(llama.seen.map((r) => r.url)).toEqual(["/v1/chat/completions"]);
    expect(llama.seen[0]?.headers.authorization).toBeUndefined();
    expect(llama.seen[0]?.headers["x-hn-run"]).toBeUndefined();
    expect(other.seen).toHaveLength(0);
    expect(node.dialled).toHaveLength(0);
    expect(node.rows()[0]?.host).toBe(`127.0.0.1:${llama.port}`);
  });

  it("answers 503 without a llama-server, and does not follow its redirect", async () => {
    const none = await setup();
    expect(await status(none.llm({ as: "local" }))).toBe(503);
    expect(none.rows()).toHaveLength(0);
    const other = await server();
    const llama = await server(302, { location: `http://127.0.0.1:${other.port}/` });
    const node = await setup({ llamaServerPort: llama.port });
    expect(await status(node.llm({ as: "local" }))).toBe(502);
    expect(other.seen).toHaveLength(0);
  });
});

/** The log can be read, but no row can be added. */
const breakWrites = (store: Store) =>
  store.run("CREATE TRIGGER fault BEFORE INSERT ON egress_log BEGIN SELECT RAISE(ABORT, 'x'); END");

const noisy = (code: number, body = `provider text ${SECRET}`) =>
  new Response(body, {
    status: code,
    headers: {
      "content-type": "application/json",
      "mcp-session-id": "session-synthetic",
      location: "https://elsewhere.example.com/",
      "set-cookie": "a=b",
      "x-echo": `Bearer ${SECRET}`,
    },
  });

describe.each(["llm", "mcp"] as const)("Egress.%s: what comes back", (route) => {
  type Node = Awaited<ReturnType<typeof setup>>;
  const call = (node: Node) => node[route]();
  const invoke = (node: Node, signal: AbortSignal | null = null) =>
    route === "llm"
      ? node.llm({ signal })
      : node.mcp("/mcp/notes", { method: "POST", body: "{}", signal });

  it.each<[number]>([[302], [429], [500]])("outcome of status %i is discarded", async (code) => {
    const node = await setup({ reply: () => noisy(code) });
    await status(invoke(node));
    expect(node.rows()[0]).toMatchObject({ outcome: "discarded", status: code, bytes_in: 0 });
  });

  it("outcome of an answer without a body is complete", async () => {
    const node = await setup({ reply: () => new Response(null, { status: 204 }) });
    await status(invoke(node));
    expect(node.rows()[0]).toMatchObject({ outcome: "complete", status: 204, bytes_in: 0 });
  });

  it("outcome of a body that fails midway is cut", async () => {
    let pulls = 0;
    const broken = new ReadableStream({
      pull: (c) => (pulls++ ? c.error(new Error("synthetic")) : c.enqueue(new Uint8Array(4))),
    });
    const node = await setup({ reply: () => new Response(broken) });
    await expect((await invoke(node)).text()).rejects.toThrow();
    expect(node.rows()[0]).toMatchObject({ outcome: "cut", status: 200, bytes_in: 4 });
  });

  it.each(["complete", "cancelled"])(
    "outcome %s is not changed by a later abort",
    async (first) => {
      const node = await setup({ reply: () => new Response("answer") });
      const abort = new AbortController();
      const response = await invoke(node, abort.signal);
      if (first === "complete") await response.text();
      else await response.body?.cancel();
      abort.abort();
      await Bun.sleep(10);
      expect(node.rows()[0]?.outcome).toBe(first);
    },
  );

  it("outcome of an abort before the headers is cancelled", async () => {
    const started = Promise.withResolvers<void>();
    const node = await setup({
      reply: (request) =>
        new Promise((_, reject) => {
          const gone = new EgressError("egress.unreachable", "synthetic");
          request.signal?.addEventListener("abort", () => reject(gone));
          started.resolve();
        }),
    });
    const abort = new AbortController();
    const response = invoke(node, abort.signal);
    await started.promise;
    abort.abort();
    await status(response);
    expect(node.rows()[0]).toMatchObject({ outcome: "cancelled", status: null });
  });

  it.each(["is read and fails", "is never read and fails", "is never read and stays open"])(
    "outcome of an abort after the headers is cancelled: the body %s",
    async (how) => {
      const abort = new AbortController();
      const body = new ReadableStream({
        start: (c) => {
          c.enqueue(new Uint8Array(4));
          if (how.endsWith("fails"))
            abort.signal.addEventListener("abort", () => c.error(new Error("aborted")));
        },
      });
      const node = await setup({ reply: () => new Response(body) });
      const response = await invoke(node, abort.signal);
      const reading = how.startsWith("is read") ? response.text().catch(() => {}) : undefined;
      abort.abort();
      await reading;
      for (let i = 0; i < 100 && !node.rows()[0]?.outcome; i++) await Bun.sleep(2);
      expect(node.rows()[0]).toMatchObject({ outcome: "cancelled", status: 200 });
    },
  );

  it.each([200, 201, 400, 401, 408, 429, 500, 503, 301, 302, 307])(
    "C-21 status %i",
    async (code) => {
      const node = await setup({ reply: () => noisy(code, code < 300 ? "answer" : undefined) });
      const response = await call(node);
      expect(response.status).toBe(code >= 300 && code < 400 ? 502 : code);
      const names = [...response.headers.keys()].sort();
      const passed = route === "llm" ? ["content-type"] : ["content-type", "mcp-session-id"];
      if (code < 300) expect(names).toEqual(passed);
      else expect(names.filter((n) => !passed.includes(n))).toEqual([]);
      const text = await response.text();
      if (code < 300) expect(text).toBe("answer");
      else {
        expect(() => JSON.parse(text)).not.toThrow();
        expect(text).not.toContain("provider text");
        expect(text).not.toContain(SECRET);
      }
    },
  );

  it("C-21 gives the same body whatever a failing provider wrote", async () => {
    let n = 0;
    const node = await setup({ reply: () => noisy(429, `provider text ${n++}`) });
    expect(await (await call(node)).text()).toBe(await (await call(node)).text());
  });

  it.each<[string, Error, number, string, number]>([
    ["a refused address", new EgressError("egress.address_refused", "x"), 403, "refused", 0],
    ["no answer", new EgressError("egress.unreachable", "x"), 502, "unreachable", 0],
    ["another error", new Error(SECRET), 502, "unreachable", 1],
  ])(
    "%s is a status, which the audit outcome records",
    async (_, error, expected, outcome, faults) => {
      const node = await setup({ reply: () => Promise.reject(error) });
      const response = await call(node);
      expect(response.status).toBe(expected);
      expect(await response.text()).not.toContain(SECRET);
      expect(node.rows()).toHaveLength(1);
      expect(node.rows()[0]).toMatchObject({ outcome, status: null });
      expect(node.faults).toEqual(faults ? [error] : []);
    },
  );

  it("streams the answer, and fills in the audit row when it is over", async () => {
    const pipe = new TransformStream<Uint8Array, Uint8Array>();
    const writer = pipe.writable.getWriter();
    const node = await setup({ reply: () => new Response(pipe.readable) });
    const response = await call(node);
    const reader = response.body?.getReader();
    void writer.write(new TextEncoder().encode("one"));
    expect(new TextDecoder().decode((await reader?.read())?.value)).toBe("one");
    expect(node.rows()[0]).toMatchObject({ outcome: null, status: null });
    void writer.write(new TextEncoder().encode("four"));
    void writer.close();
    while (!(await reader?.read())?.done);
    expect(node.rows()[0]).toMatchObject({ outcome: "complete", status: 200, bytes_in: 7 });
  });

  it("fills in the audit row when the answer is cancelled", async () => {
    const endless = new ReadableStream({ pull: (c) => c.enqueue(new Uint8Array(4)) });
    const node = await setup({ reply: () => new Response(endless) });
    const reader = (await call(node)).body?.getReader();
    await reader?.read();
    await reader?.cancel();
    expect(node.rows()[0]).toMatchObject({ outcome: "cancelled", status: 200 });
    expect(node.rows()[0]?.bytes_in).toBeGreaterThanOrEqual(4);
  });

  it("C-26 writes the audit row before dialling, with no body, secret, job or path", async () => {
    const node = await setup();
    expect(await status(call(node))).toBe(200);
    expect(node.rowsAtDial).toEqual([1]);
    expect(node.rows()).toEqual([
      expect.objectContaining({
        at: node.clock.now(),
        run_id: route === "llm" ? "run-synthetic" : "run-mcp",
        route,
        host: route === "llm" ? "api.example.com:443" : "mcp.example.com:8443",
        bytes_out: node.dialled[0]?.body?.byteLength,
        outcome: "complete",
        status: 200,
        bytes_in: 8,
      }),
    ]);
    const stored = JSON.stringify(node.rows());
    for (const banned of [MARKER, SECRET, "main_agent", "/v1", "/rpc"]) {
      expect(stored).not.toContain(banned);
    }
  });

  it("dials nothing and answers 503 when the audit row cannot be written", async () => {
    const node = await setup();
    breakWrites(node.store);
    expect(await status(call(node))).toBe(503);
    expect(node.dialled).toHaveLength(0);
    expect(node.faults).toHaveLength(1);
  });
});

describe("an answer that the total limit cuts", () => {
  it.each(["goes silent", "is still sending"])(
    "C-26 is logged cut, never complete, when its body ends with the connection: the server %s",
    async (how) => {
      const sockets: Socket[] = [];
      const provider = createNet((socket) => {
        sockets.push(socket);
        socket.on("error", () => {});
        socket.once("data", () => {
          socket.write("HTTP/1.1 200 OK\r\nconnection: close\r\n\r\nabc");
          if (how === "goes silent") return;
          const drip = setInterval(() => socket.write("a"), 30);
          socket.on("close", () => clearInterval(drip));
        });
      });
      await new Promise<void>((done) => provider.listen(0, "127.0.0.1", done));
      cleanup.push(() => {
        for (const socket of sockets) socket.destroy();
        provider.close();
      });
      const { port } = provider.address() as AddressInfo;
      const node = await setup({ dialRemote: localDial(port, { startMs: 200, totalMs: 600 }) });
      const response = await node.llm();
      await expect(response.text()).rejects.toThrow();
      expect(node.rows()[0]).toMatchObject({ outcome: "cut", status: 200 });
    },
  );
});

describe("what a call costs", () => {
  it("C-03 a finished call leaves nothing behind", async () => {
    const llama = await server();
    const node = await setup({ llamaServerPort: llama.port });
    const { signal } = new AbortController();
    const content = "a".repeat(4 << 20);
    const send = () =>
      status(node.llm({ as: "local", signal, body: says({ type: "text", text: content }) }));
    const held = async () => {
      Bun.gc(true);
      await Bun.sleep(100);
      Bun.gc(true);
      return process.memoryUsage().arrayBuffers;
    };
    expect(await send()).toBe(200);
    const before = await held();
    for (let i = 0; i < 30; i++) await send();
    expect((await held()) - before).toBeLessThan(60e6);
  }, 30_000);

  it("a schema with millions of numbers goes out about as fast as it can be read", async () => {
    const body = raw(`{"enum":[${"0,".repeat(3_000_000 - 1)}0]}`);
    // Against this machine's own speed, so that a slow one does not fail it.
    const times = [1, 2, 3].map(() => {
      const began = performance.now();
      JSON.stringify(JSON.parse(body));
      return performance.now() - began;
    });
    const node = await setup();
    const began = performance.now();
    expect(await status(node.llm({ body }))).toBe(200);
    expect(performance.now() - began).toBeLessThan(Math.min(...times) * 12 + 200);
  }, 30_000);
});

/** Prices that tell input from output, so that a mixed up count shows. */
const PRICES = { input: 3, output: 7 };
const priced = (tier: "local" | "small", price: Json, base = "active") => {
  const file = fixture(base) as Json & { tiers: Record<string, Json> };
  Object.assign(file.tiers[tier] as Json, { pricePerMtokUsd: price });
  expect(validate("model-routing", file).ok).toBe(true);
  return file;
};
const usd = (input: number, output: number, price = PRICES) =>
  (input * price.input + output * price.output) / 1e6;

describe("Egress.llm: a model request is counted before it goes out", () => {
  it.each(["small", "local"])("C-10 402 on %s when the run may make no request", async (as) => {
    const llama = await server();
    const node = await setup({ llamaServerPort: llama.port });
    node.live.mayCall = false;
    expect(await status(node.llm({ as }))).toBe(402);
    expect(node.begun).toHaveLength(1);
    expect(node.dialled.length + llama.seen.length).toBe(0);
    expect(node.rows()).toHaveLength(0);
  });

  it("C-10 asks once for each request, right before the audit row", async () => {
    const node = await setup();
    expect(await status(node.llm())).toBe(200);
    expect([node.begun, node.rowsAtBegin, node.rowsAtDial]).toEqual([[true], [0], [1]]);
  });

  it("C-10 a request that is refused for another reason is not counted", async () => {
    const node = await setup();
    for (const call of [
      { path: "/llm/v1/models" },
      { method: "GET" },
      { handle: "other-handle" },
      { job: "unknown_job" },
      { body: "{" },
      { body: " ".repeat(MAX_BODY_BYTES + 1) },
      { as: "local" }, // no llama-server: 503
    ]) {
      expect(await status(node.llm(call))).toBeGreaterThanOrEqual(400);
    }
    expect(node.begun).toEqual([]);
    expect(await status(node.llm())).toBe(200);
    expect(node.begun).toEqual([true]);
  });

  it.each<[string, Partial<Setup>]>([
    ["a provider that is not configured", { providers: new Map() }],
    ["a token that the vault lacks", { secret: () => undefined }],
    ["a mark above the clearance", { mark: "local_only" }],
  ])("C-10 %s refuses before the request is counted", async (_, over) => {
    const llama = await server();
    const node = await setup({ ...over, llamaServerPort: llama.port });
    expect(await status(node.llm())).toBe(403);
    expect(node.begun).toEqual([]);
    expect(await status(node.llm({ job: "reader_text", as: "local" }))).toBe(200);
    expect(node.begun).toEqual([false]);
  });

  it.each<[string, "local" | "small", Json, string, boolean]>([
    ["a cloud tier with prices", "small", { input: 1, output: 1 }, "active", true],
    ["a free cloud tier", "small", { input: 0, output: 0 }, "active", false],
    ["a price for output only", "small", { input: 0, output: 1 }, "active", true],
    ["a local tier with a price", "local", { input: 1, output: 0 }, "active", true],
    ["a free local tier", "local", { input: 0, output: 0 }, "active", false],
    ["a local tier without prices", "local", { input: null, output: null }, "draft", false],
  ])("says whether %s is paid", async (_, tier, price, base, isPaid) => {
    const llama = await server();
    const node = await setup({ file: priced(tier, price, base), llamaServerPort: llama.port });
    expect(await status(node.llm({ as: tier }))).toBe(200);
    expect(node.begun).toEqual([isPaid]);
  });

  it("C-10 counts the turn and charges nothing when the audit row cannot be written", async () => {
    const node = await setup();
    breakWrites(node.store);
    expect(await status(node.llm())).toBe(503);
    expect([node.begun, node.charges]).toEqual([[true], [0]]);
  });
});

describe("Egress.llm: what a request is charged", () => {
  const USAGE = { prompt_tokens: 1000, completion_tokens: 500 };
  const COST = usd(USAGE.prompt_tokens, USAGE.completion_tokens);
  const utf8 = (text: string) => new TextEncoder().encode(text);
  const byByte = (text: string) => [...utf8(text)].map((b) => Uint8Array.of(b));
  const data = (value: unknown) => `data: ${JSON.stringify(value)}\n\n`;
  const SSE = [
    data({ choices: [{ delta: { content: "a" } }], usage: null }),
    data({ usage: { prompt_tokens: 1, completion_tokens: 1 } }),
    data({ note: "Zoë 試験 🧪", usage: USAGE }),
    data({ choices: [] }),
    "data: [DONE]\n\n",
  ].join("");

  /** A provider answer in these parts; `after` says what follows the last one. */
  const answering =
    (parts: Uint8Array[], after: "close" | "fail" | "wait" = "close", type = "text/event-stream") =>
    () => {
      let at = 0;
      const body = new ReadableStream<Uint8Array>({
        pull(c) {
          const part = parts[at++];
          if (part) c.enqueue(part);
          else if (after === "close") c.close();
          else if (after === "fail") c.error(new Error("synthetic"));
          else return new Promise<void>(() => {});
        },
      });
      return new Response(body, { headers: { "content-type": type } });
    };
  async function node(over: Setup) {
    const made = await setup({ file: priced("small", PRICES), ...over });
    const bytesOut = () => made.dialled[0]?.body?.byteLength ?? Number.NaN;
    return { ...made, bytesOut };
  }
  const only = (charges: number[], expected: number) => {
    expect(charges).toHaveLength(1);
    expect(charges[0]).toBeCloseTo(expected, 12);
  };

  it.each<[string, Uint8Array[], string]>([
    ["a JSON answer", [utf8(JSON.stringify({ ok: 1, usage: USAGE }))], "application/json"],
    [
      "a JSON answer of many lines, byte by byte",
      byByte(JSON.stringify({ note: "試 🧪", usage: USAGE }, null, 2)),
      "application/json",
    ],
    ["the last SSE line with a count", [utf8(SSE)], "text/event-stream"],
    ["SSE lines byte by byte", byByte(SSE), "text/event-stream"],
    ["SSE lines that end in CR LF", byByte(SSE.replaceAll("\n", "\r\n")), "text/event-stream"],
  ])("takes the provider's own count: %s", async (_, parts, type) => {
    const n = await node({ reply: answering(parts, "close", type) });
    const body = chat({ stream: type === "text/event-stream" });
    expect(await status(n.llm({ body }))).toBe(200);
    only(n.charges, COST);
  });

  it.each<[string, number]>([
    ["small", 1],
    ["large", 2],
  ])("takes the price of the tier that was used: %s", async (as, price) => {
    const node = await setup({ reply: () => Response.json({ usage: USAGE }) });
    expect(await status(node.llm({ as }))).toBe(200);
    only(node.charges, (1500 * price) / 1e6);
  });

  it.each<[string, string]>([
    ["no count", '{"ok":1}'],
    ["a null count", '{"usage":null}'],
    ["a negative count", '{"usage":{"prompt_tokens":-1,"completion_tokens":1}}'],
    ["a fraction", '{"usage":{"prompt_tokens":1.5,"completion_tokens":1}}'],
    ["a text", '{"usage":{"prompt_tokens":"1","completion_tokens":1}}'],
    ["an unsafe number", '{"usage":{"prompt_tokens":1,"completion_tokens":9007199254740992}}'],
    ["half a count", '{"usage":{"prompt_tokens":1}}'],
    ["no JSON", "not JSON é"],
    ["SSE lines without one", 'data: {"choices":[]}\n\ndata: [DONE]\n\n'],
  ])("counts every byte as a token for an answer with %s", async (_, text) => {
    const n = await node({ reply: answering([utf8(text)]) });
    expect(await status(n.llm({ body: chat({ stream: text.startsWith("data") }) }))).toBe(200);
    only(n.charges, usd(n.bytesOut(), utf8(text).length));
  });

  it("counts the bytes of an answer without a body", async () => {
    const n = await node({ reply: () => new Response(null, { status: 204 }) });
    expect(await status(n.llm())).toBe(204);
    only(n.charges, usd(n.bytesOut(), 0));
  });

  it.each<[string, string, number | undefined]>([
    ["without a count", "abcd", undefined],
    ["after a count", data({ usage: USAGE }), COST],
  ])("charges an answer that is cut %s", async (_, text, cost) => {
    const n = await node({ reply: answering([utf8(text)], "fail") });
    await expect((await n.llm({ body: chat({ stream: true }) })).text()).rejects.toThrow();
    only(n.charges, cost ?? usd(n.bytesOut(), 4));
  });

  it("charges an answer that is cancelled, once, also when an abort follows", async () => {
    const n = await node({ reply: answering([utf8("abcd")], "wait") });
    const abort = new AbortController();
    const reader = (await n.llm({ signal: abort.signal })).body?.getReader();
    await reader?.read();
    await reader?.cancel();
    abort.abort();
    only(n.charges, usd(n.bytesOut(), 4));
  });

  it("charges once when an abort follows a finished answer", async () => {
    const n = await node({ reply: answering([utf8(JSON.stringify({ usage: USAGE }))]) });
    const abort = new AbortController();
    expect(await status(n.llm({ signal: abort.signal }))).toBe(200);
    abort.abort();
    await Bun.sleep(5);
    only(n.charges, COST);
  });

  it("charges an answer whose run is over by then", async () => {
    const n = await node({ reply: answering([utf8(JSON.stringify({ usage: USAGE }))]) });
    const response = await n.llm();
    n.live.known = false;
    await response.text();
    only(n.charges, COST);
  });

  it.each<[string, string, number | undefined]>([
    ["without a count", "abcd", undefined],
    ["after a count", data({ usage: USAGE }), COST],
  ])("C-10 charges during the abort itself, %s", async (_, text, cost) => {
    const n = await node({ reply: answering([utf8(text)], "wait") });
    const abort = new AbortController();
    const body = chat({ stream: true });
    const reader = (await n.llm({ body, signal: abort.signal })).body?.getReader();
    await reader?.read();
    expect(n.charges).toEqual([]);
    abort.abort();
    // No await: the run's last record is made right after.
    only(n.charges, cost ?? usd(n.bytesOut(), utf8(text).length));
  });

  it("C-10 a request that was stopped already is counted, logged and charged, but not sent", async () => {
    const n = await node({});
    const pipe = new TransformStream<Uint8Array, Uint8Array>();
    const abort = new AbortController();
    const response = n.llm({ body: pipe.readable, signal: abort.signal });
    abort.abort();
    const writer = pipe.writable.getWriter();
    void writer.write(utf8(JSON.stringify(chat())));
    void writer.close();
    expect(await status(response)).toBe(502);
    expect(n.dialled).toHaveLength(0);
    expect(n.rows()).toMatchObject([{ outcome: "cancelled" }]);
    only(n.charges, usd(Number(n.rows()[0]?.bytes_out), 0));
  });

  it("C-10 charges the request when it is aborted before any answer", async () => {
    const started = Promise.withResolvers<void>();
    const n = await node({
      reply: (request) =>
        new Promise((_, reject) => {
          const gone = new EgressError("egress.unreachable", "synthetic");
          request.signal?.addEventListener("abort", () => reject(gone));
          started.resolve();
        }),
    });
    const abort = new AbortController();
    const response = n.llm({ signal: abort.signal });
    await started.promise;
    abort.abort();
    only(n.charges, usd(n.bytesOut(), 0));
    await status(response);
    expect(n.charges).toHaveLength(1);
  });

  const counted = JSON.stringify({ usage: USAGE });
  it.each<[string, () => Response | Promise<Response>]>([
    ["discarded 429", () => noisy(429, counted)],
    ["discarded 500", () => noisy(500, counted)],
    ["a redirect", () => noisy(302, counted)],
    ["refused", () => Promise.reject(new EgressError("egress.address_refused", "x"))],
  ])("charges nothing for a request that is %s", async (_, reply) => {
    const n = await node({ reply });
    await status(n.llm());
    expect([n.begun, n.charges]).toEqual([[true], [0]]);
  });

  it("C-10 charges what was sent when no answer came: the provider can have read it", async () => {
    const gone = new EgressError("egress.unreachable", "x");
    const n = await node({ reply: () => Promise.reject(gone) });
    expect(await status(n.llm())).toBe(502);
    only(n.charges, usd(n.bytesOut(), 0));
  });

  it("C-10 a count that comes early does not make a cut answer cheaper", async () => {
    const early = data({ usage: { prompt_tokens: 1, completion_tokens: 0 } });
    const n = await node({ reply: answering([utf8(early)], "fail") });
    await expect((await n.llm({ body: chat({ stream: true }) })).text()).rejects.toThrow();
    only(n.charges, usd(n.bytesOut(), utf8(early).length));
  });

  it("C-10 an answer that is too large has no count, also when its end has one", async () => {
    const large = new Uint8Array(MAX_BODY_BYTES + 1).fill(32);
    const n = await node({ reply: answering([large, utf8(counted)], "close") });
    expect(await status(n.llm())).toBe(200);
    only(n.charges, usd(n.bytesOut(), large.length + utf8(counted).length));
  });
});

describe("Egress.llm: a streamed answer always carries the count", () => {
  it.each<[string, Json]>([
    ["no stream_options", {}],
    ["null", { stream_options: null }],
    ["an empty object", { stream_options: {} }],
    ["include_usage false", { stream_options: { include_usage: false } }],
  ])("C-10 asks for it when the caller gave %s", async (_, given) => {
    const node = await setup();
    expect(await status(node.llm({ body: chat({ stream: true, ...given }) }))).toBe(200);
    expect(node.sent().stream_options).toEqual({ include_usage: true });
  });

  it.each<[string, Json]>([
    ["no stream", {}],
    ["stream false", { stream: false, stream_options: { include_usage: false } }],
    ["stream null", { stream: null }],
  ])("leaves stream_options as they are with %s", async (_, given) => {
    const node = await setup();
    expect(await status(node.llm({ body: chat(given) }))).toBe(200);
    expect(node.sent().stream_options).toEqual(given.stream_options as Json | undefined);
  });
});

describe("Egress.llm: a run on the local tier stays on this node", () => {
  it.each<[string, string]>([
    ["main_agent", "small"],
    ["main_agent", "large"],
    ["compaction", "small"],
    ["reader_text", "small"],
  ])("C-04 %s on %s is refused", async (job, as) => {
    const node = await setup({ tier: "local" });
    expect(await status(node.llm({ job, as }))).toBe(403);
    expect(node.dialled).toHaveLength(0);
    expect(node.rows()).toHaveLength(0);
    expect(node.begun).toEqual([]);
  });

  it.each(["main_agent", "compaction", "reader_text"])("%s still reaches local", async (job) => {
    const llama = await server();
    const node = await setup({ tier: "local", llamaServerPort: llama.port });
    expect(await status(node.llm({ job, as: "local" }))).toBe(200);
    expect(llama.seen).toHaveLength(1);
  });
});

describe("abort and Egress.mcp", () => {
  it("request.signal aborts the outbound request", async () => {
    const abort = new AbortController();
    const started = Promise.withResolvers<Outbound>();
    const node = await setup({
      reply: (request) =>
        new Promise((_, reject) => {
          request.signal?.addEventListener("abort", () => reject(new Error("aborted")));
          started.resolve(request);
        }),
    });
    const response = node.llm({ signal: abort.signal });
    const outbound = await started.promise;
    abort.abort();
    expect(outbound.signal?.aborted).toBe(true);
    expect((await response).status).toBe(502);
  });

  it.each(["POST", "GET", "DELETE"])("passes %s with its own headers only", async (method) => {
    const node = await setup();
    const passed = {
      accept: "text/event-stream",
      "content-type": "application/json",
      "mcp-session-id": "session-synthetic",
      "mcp-protocol-version": "2025-06-18",
      "last-event-id": "4",
    };
    const headers = { ...passed, cookie: "a=b", authorization: "caller", "x-hn-run": RUN };
    const body = method === "POST" ? '{"store":true}' : undefined;
    expect(await status(node.mcp("/mcp/notes", { method, headers, body }))).toBe(200);
    expect(node.dialled[0]?.method).toBe(method);
    expect(node.dialled[0]?.url.href).toBe("https://mcp.example.com:8443/rpc");
    const out = Object.fromEntries(new Headers(node.dialled[0]?.headers));
    expect(out).toEqual({ ...passed, authorization: `Bearer ${SECRET}` });
    expect(new TextDecoder().decode(node.dialled[0]?.body)).toBe(body ?? "");
    expect(node.rows()[0]?.bytes_out).toBe(body?.length ?? 0);
  });

  it.each([
    "/mcp/unknown",
    "/mcp/constructor",
    "/mcp/__proto__",
    "/mcp/notes/more",
    "/mcp/notes?a=1",
    "/mcp",
  ])("answers 404 for %s", async (path) => {
    const node = await setup();
    expect(await status(node.mcp(path))).toBe(404);
    expect(node.dialled).toHaveLength(0);
    expect(node.rows()).toHaveLength(0);
  });

  it.each<[string, RequestInit, number]>([
    ["another method", { method: "PUT", body: "{}" }, 405],
    ["a body that is too large", { method: "POST", body: " ".repeat(MAX_BODY_BYTES + 1) }, 413],
  ])("refuses %s", async (_, init, expected) => {
    const node = await setup();
    expect(await status(node.mcp("/mcp/notes", init))).toBe(expected);
    expect(node.dialled).toHaveLength(0);
  });
});
