import { afterAll, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { type Redacted, redact } from "@hn/log";
import type { CapabilityManifest, DataClass } from "@hn/spec-schema";
import { hostileToolLists } from "@hn/testkit";
import { parseToolName } from "@hn/validate";
import { Egress, type Outbound } from "../../egress/index";
import { Dispatch, type RunRequest, type ToolContext } from "../../harness/dispatch/index";
import {
  describeTool,
  type Json,
  newId,
  READ,
  request,
  type SetupOptions,
  setup,
} from "../../harness/dispatch/setup.bun.test";
import { LaunchError, type LaunchedServer, type ServerOptions } from "../../launcher/index";
import {
  type Connector,
  integrityOf,
  MAX_ANSWER_BYTES,
  McpClient,
  type McpClientOptions,
  type McpError,
  pinOf,
  readConnectorTools,
  remoteServers,
  type ToolDefinition,
} from "./index";

const TOKEN = "synthetic/notes+token?1";
const SEARCH = "mcp__notes__search";
const MARKER = "synthetic-argument-marker";
type Stdio = Extract<CapabilityManifest, { kind: "mcp-stdio" }>;
type Http = Extract<CapabilityManifest, { kind: "mcp-http" }>;

const common = {
  id: "notes",
  sandbox: "os",
  fs: { read: ["$SELF"], write: ["$TMP"] },
  network: { allow: ["api.notes.example.test:443"] },
  secrets: [{ env: "NOTES_TOKEN", vault: "notes/oauth" }],
  data_in: ["shareable", "pseudonymizable"] as DataClass[],
  data_out: "pseudonymizable" as DataClass,
  tools: { pinned: `sha256:${"0".repeat(64)}`, default_risk: "irreversible" },
  limits: { mem_mb: 512, pids: 64, cpu_s: 30, call_timeout_s: 1 },
} as const;
/** An approved tool with a definition. */
const define = (name: string) => ({ name, ...describeTool(name) });
/** What the manifest says of these tools. */
const approve = (names: string[]) => ({
  ...common.tools,
  approved: names.map((name) => ({ name, ...(name === "search" && { risk: "read" as const }) })),
});
/** With the manifest pinned to these definitions. */
const pinned = <T extends Connector>(connector: T): T => {
  const { manifest, tools } = connector;
  const pin = { ...manifest.tools, pinned: pinOf(tools) };
  return { ...connector, manifest: { ...manifest, tools: pin } };
};
const roots: string[] = [];
afterAll(() => {
  for (const root of roots) fs.rmSync(root, { recursive: true, force: true });
});
/** The installed files of a stdio server, in a new place. */
function install(): string {
  const files = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), "hn-mcp-")));
  roots.push(files);
  fs.writeFileSync(join(files, "server"), "synthetic server", { mode: 0o755 });
  fs.writeFileSync(join(files, "lib.js"), "synthetic lib", { mode: 0o644 });
  fs.symlinkSync("lib.js", join(files, "link"));
  return files;
}
const FILES = install();
const INTEGRITY = await integrityOf(FILES, ["$SELF/server"]);
const stdio = (over: Partial<Stdio> = {}, tools = ["search", "create_page"]): Connector =>
  pinned({
    manifest: {
      ...common,
      kind: "mcp-stdio",
      command: ["$SELF/server", "--quiet"],
      integrity: INTEGRITY,
      tools: approve(tools),
      ...over,
    } as Stdio,
    tools: tools.map(define),
    files: FILES,
  });
const HOST = { allow: ["mcp.example.com:443"] };
const http = (over: Partial<Http> = {}, tools = ["search"]): Connector =>
  pinned({
    manifest: {
      ...common,
      kind: "mcp-http",
      url: "https://mcp.example.com/rpc",
      network: HOST,
      tools: approve(tools),
      ...over,
    } as Http,
    tools: tools.map(define),
  });
const KINDS = [
  ["stdio", stdio],
  ["http", http],
] as const;

const TEXT = { content: [{ type: "text", text: "synthetic result" }] };
/** What the fake server does with `tools/call`. Undefined: no answer. */
type OnCall = (params: Json, nth: number) => Json | undefined | Promise<Json | undefined>;

/** What the fake server says to `tools/list`. */
type OnList = (params: Json) => Json | Promise<Json>;
const NOTICE = { jsonrpc: "2.0", method: "notifications/tools/list_changed" };

/** The fake MCP server, whatever carries its messages. */
function fakeServer(onCall: OnCall, onList: OnList, version = "2025-11-25") {
  const seen: Json[] = [];
  let calls = 0;
  const answer = async (message: Json): Promise<Json | undefined> => {
    seen.push(message);
    if (message.id === undefined) return undefined;
    if (message.method === "initialize") {
      const result = { protocolVersion: version, capabilities: { tools: {} }, serverInfo: {} };
      return { jsonrpc: "2.0", id: message.id, result };
    }
    if (message.method === "tools/list")
      return { jsonrpc: "2.0", id: message.id, ...(await onList(message.params as Json)) };
    calls += 1;
    const said = await onCall(message.params as Json, calls);
    return said && { jsonrpc: "2.0", id: message.id, ...said };
  };
  return { seen, answer, methods: () => seen.map(({ method }) => method) };
}

/** A LaunchedServer without a process. */
function fakeChild(
  server: ReturnType<typeof fakeServer>,
  { raw, isStuck, announce }: Pick<Options, "raw" | "isStuck" | "announce">,
) {
  const [stdin, stdout] = [new PassThrough(), new PassThrough()];
  const exit = Promise.withResolvers<{ code: number | null; signal: null }>();
  let hasEnded = false;
  const stop = async () => {
    hasEnded = true;
    if (isStuck) throw new LaunchError("launcher.kill_failed", "synthetic");
    exit.resolve({ code: 0, signal: null });
  };
  let rest = "";
  stdin.on("data", async (chunk) => {
    const lines = (rest + String(chunk)).split("\n");
    rest = lines.pop() ?? "";
    for (const line of lines) {
      const message = JSON.parse(line) as Json;
      if (message.method === "tools/call") raw?.(stdout);
      const said = await server.answer(message);
      if (!said || hasEnded) continue;
      // In one piece, so that the notice is there when the reply is.
      const notice = announce?.(said) ? `${JSON.stringify(NOTICE)}\n` : "";
      stdout.write(`${JSON.stringify(said)}\n${notice}`);
    }
  });
  const call = async <T>(work: () => Promise<T>): Promise<T> => {
    const gone = new LaunchError("launcher.exited", "synthetic");
    if (hasEnded) throw gone;
    let timer: Timer | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new LaunchError("launcher.call_timeout", "synthetic")), 100);
    });
    const ended = exit.promise.then(() => Promise.reject(gone));
    try {
      return await Promise.race([work(), late, ended]);
    } catch (error) {
      await stop();
      throw error;
    } finally {
      clearTimeout(timer);
    }
  };
  const child = { stdin, stdout, exited: exit.promise, stop, call };
  return { child: child as unknown as LaunchedServer, stop, isRunning: () => !hasEnded };
}

interface Options {
  onCall?: OnCall;
  version?: string;
  raw?: (out: PassThrough) => void;
  /** It cannot be killed. */
  isStuck?: boolean;
  /** Turns the server's message into its HTTP response. */
  respond?: (said: Json | undefined) => Response;
  secret?: () => Redacted<string> | undefined;
  onLaunch?: () => void;
  /** Tools of the host beside those of the server. */
  tools?: SetupOptions["tools"];
  /** What `tools/list` says now; a test may change it. Else the approved definitions. */
  listed?: { tools: unknown[] };
  onList?: OnList;
  /** Whether the server says with this message that its list has changed. */
  announce?: (said: Json) => boolean;
  now?: () => number;
  onSuspend?: McpClientOptions["onSuspend"];
}

const stream = (chunks: string[]) =>
  new Response(
    new ReadableStream({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(Buffer.from(chunk));
        controller.close();
      },
    }),
    { headers: { "content-type": "text/event-stream; charset=utf-8" } },
  );

/** The client behind the real Dispatch, and for HTTP the real Egress too. */
async function node(connectors: Connector[], options: Options = {}) {
  const { onCall = () => ({ result: TEXT }), version, onLaunch } = options;
  const { secret = () => redact(TOKEN) } = options;
  const respond =
    options.respond ??
    ((said) => {
      if (!said) return new Response(null, { status: 202 });
      if (options.announce?.(said))
        return stream([NOTICE, said].map((message) => `data: ${JSON.stringify(message)}\n\n`));
      return Response.json(said, { headers: { "mcp-session-id": "synthetic-session" } });
    });
  const listed = options.listed ?? { tools: connectors.flatMap((one) => [...one.tools]) };
  const onList = options.onList ?? (() => ({ result: { tools: listed.tools } }));
  const server = fakeServer(onCall, onList, version);
  const launched: ServerOptions[] = [];
  const children: ReturnType<typeof fakeChild>[] = [];
  const dialled: Outbound[] = [];
  const faults: unknown[] = [];
  let client!: McpClient;
  const n = await setup(
    { secret, ...(options.tools && { tools: options.tools }) },
    {
      dispatch: (all, { store }) => {
        const egress = new Egress({
          store,
          routingFile: "/synthetic/none.json",
          providers: new Map(),
          mcpServers: remoteServers(connectors),
          secret,
          now: () => 0,
          onFault: () => {},
          dialRemote: async (request) => {
            dialled.push(request);
            const text = await new Response(request.body as Uint8Array<ArrayBuffer>).text();
            const stopped = new Promise<never>((_, reject) => {
              request.signal?.addEventListener("abort", () => reject(new Error("synthetic abort")));
            });
            const said = await Promise.race([server.answer(JSON.parse(text)), stopped]);
            return respond(said);
          },
        });
        client = new McpClient({
          connectors,
          egress,
          launch: { jail: "/synthetic/hn-jail", dataDir: "/synthetic/data" },
          launchServer: async (given) => {
            launched.push(given);
            onLaunch?.();
            const child = fakeChild(server, options);
            children.push(child);
            return child.child;
          },
          onFault: (error) => faults.push(error),
          ...(options.now && { now: options.now }),
          ...(options.onSuspend && { onSuspend: options.onSuspend }),
        });
        return new Dispatch({ ...all, tools: new Map([...all.tools, ...client.tools]) });
      },
    },
  );
  const run = async (over: Partial<RunRequest> = {}, tool = SEARCH) => {
    const tools = [...client.tools.keys(), ...Object.keys(options.tools ?? {})];
    const { wire, handle, runId } = await n.running({ tools }, over);
    const call = (args: Json = { query: MARKER }) => wire.call(handle, tool, args);
    return { call, record: () => n.dispatch.record(runId), wire, handle, runId };
  };
  const codes = () => faults.map((error) => (error as McpError).code);
  return { ...n, ...server, client, run, launched, children, dialled, faults, codes };
}

const FAILED = { status: "failed", code: "tool_error", taint: "pseudonymizable" };
const UNAVAILABLE = { status: "failed", code: "unavailable", taint: "shareable" };

describe("the table", () => {
  const table = (connectors: Connector[]) =>
    new McpClient({
      connectors,
      egress: { mcp: async () => new Response() },
      launch: { jail: "/synthetic/hn-jail", dataDir: "/synthetic/data" },
    }).tools;

  test("a tool has the risk of the manifest, or else its default", () => {
    const tools = table([stdio()]);
    expect(tools.get(SEARCH)).toMatchObject({ risk: "read", dataClass: "pseudonymizable" });
    expect(tools.get("mcp__notes__create_page")).toMatchObject({ risk: "irreversible" });
    expect(table([stdio({}, ["constructor"])]).get("mcp__notes__constructor")).toMatchObject({
      risk: "irreversible",
    });
  });

  test("a tool has the approved description and argument schema", () => {
    const { description, inputSchema } = describeTool("search");
    expect(table([stdio()]).get(SEARCH)).toMatchObject({ description, inputSchema });
  });

  test("a tool that run.start would refuse makes its connector invalid", () => {
    const having = (description: string) => () =>
      table([pinned({ ...stdio({}, ["search"]), tools: [{ ...define("search"), description }] })]);
    const message = expect.objectContaining({ code: "mcp.invalid_connector" });
    expect(having("")).toThrow(message);
    expect(having("x".repeat(16_385))).toThrow(message);
    expect(having("x".repeat(16_384))().size).toBe(1);
  });

  test("C-16 definitions that do not match the pin are refused", () => {
    const message = expect.objectContaining({ code: "mcp.invalid_connector" });
    for (const connector of [stdio(), http()]) {
      const tools = connector.tools.map((tool) => ({ ...tool, description: "Synthetic other." }));
      expect(() => table([{ ...connector, tools }])).toThrow(message);
    }
  });

  test("C-14 a name that does not fit the grammar gets a short hash", () => {
    const names = ["a.b", "a_b", "a-b", "__", ".", "x".repeat(128), "getUser", "getuser"];
    for (const id of ["notes", "n".repeat(48)]) {
      const tools = [...table([stdio({ id }, names)]).keys()];
      expect(new Set(tools).size).toBe(names.length);
      for (const name of tools) expect(parseToolName(name)).toMatchObject({ server: id });
    }
  });

  test("a connector that cannot work is refused", () => {
    const code = { code: "mcp.invalid_connector" };
    const both = [...common.secrets, { env: "OTHER", vault: "notes/other" }];
    const { files: _, ...noFiles } = stdio();
    const cases: Connector[][] = [
      [stdio(), http()],
      [stdio({}, ["search", "search"])],
      [stdio({ integrity: "none" })],
      [http({ secrets: both })],
      [http({ url: "https://other.example.com/rpc" })],
      [
        stdio({
          secrets: Array.from({ length: 11 }, (_, i) => ({ env: `S${i}`, vault: `notes/s${i}` })),
        }),
      ],
      [noFiles],
    ];
    for (const connectors of cases)
      expect(() => table(connectors)).toThrow(expect.objectContaining(code));
  });

  test("C-14 only approved tools are offered, each with one definition", () => {
    const message = expect.objectContaining({ code: "mcp.invalid_connector" });
    const defining = (connector: Connector, names: string[]) => () =>
      table([pinned({ ...connector, tools: names.map(define) })]);
    for (const connector of [stdio(), http({}, ["search", "create_page"])]) {
      expect(defining(connector, ["search", "create_page", "delete_page"])).toThrow(message);
      expect(defining(connector, ["search", "delete_page"])).toThrow(message);
      expect(defining(connector, ["search"])).toThrow(message);
      expect(defining(connector, ["search", "search", "create_page"])).toThrow(message);
      expect([...defining(connector, ["create_page", "search"])().keys()].sort()).toEqual([
        "mcp__notes__create_page",
        "mcp__notes__search",
      ]);
    }
  });

  test("C-04 a manifest states how private its answers are, no less than what it receives", () => {
    const message = expect.objectContaining({ code: "mcp.invalid_connector" });
    for (const connector of [stdio(), http()]) {
      const { data_out: _, ...without } = connector.manifest;
      const lower = { ...connector.manifest, data_out: "shareable" as const };
      for (const manifest of [without as Stdio, lower])
        expect(() => table([{ ...connector, manifest }])).toThrow(message);
    }
  });

  test("C-04 only a server that cannot reach a network may receive local_only data", () => {
    const data_in: DataClass[] = ["shareable", "local_only"];
    const over = { data_in, data_out: "local_only" as const };
    const message = expect.objectContaining({ code: "mcp.invalid_connector" });
    expect(() => table([http(over)])).toThrow(message);
    expect(() => table([http({ ...over, network: { allow: [] } })])).toThrow(message);
    expect(() => table([stdio(over)])).toThrow(message);
    const offline = table([stdio({ ...over, network: { allow: [] } })]);
    expect(offline.get(SEARCH)).toMatchObject({ dataClass: "local_only" });
  });
});

describe.each(KINDS)("a call over %s", (kind, connector) => {
  test("P1-GATE-04 C-19 it reaches the server and its result comes back, untrusted", async () => {
    const n = await node([connector()]);
    const run = await n.run({ briefTrusted: true });
    expect(run.record()?.untrusted).toBe(false);
    expect(await run.call()).toEqual({ status: "ok", content: TEXT, taint: "pseudonymizable" });
    expect(run.record()).toMatchObject({ untrusted: true, mark: "pseudonymizable" });
    const first = ["initialize", "notifications/initialized", "tools/list", "tools/call"];
    expect(n.methods()).toEqual(first);
    expect(n.seen[2]?.params).toEqual({});
    expect(n.seen[3]?.params).toEqual({ name: "search", arguments: { query: MARKER } });
    await run.call();
    expect(n.methods().slice(4)).toEqual(["tools/call"]);
    expect(n.launched).toHaveLength(kind === "stdio" ? 1 : 0);
    expect(n.faults).toEqual([]);
  });

  test("C-04 taint blocks a call above what the server may receive, also of a read tool", async () => {
    const n = await node([connector()]);
    const run = await n.run({ briefClass: "local_only" });
    const content = { error: "above_clearance" };
    expect(await run.call()).toEqual({ ...UNAVAILABLE, code: "invalid_args", content });
    expect([n.seen, n.launched, n.dialled]).toEqual([[], [], []]);
  });

  test("C-04 a server for shareable data gets nothing pseudonymizable", async () => {
    const n = await node([connector({ data_in: ["shareable"], data_out: "shareable" })]);
    const [low, high] = [await n.run(), await n.run({ briefClass: "pseudonymizable" })];
    expect(await low.call()).toMatchObject({ status: "ok", taint: "shareable" });
    const before = n.seen.length;
    expect(await high.call()).toMatchObject({ status: "failed", code: "invalid_args" });
    expect(n.seen).toHaveLength(before);
  });

  const PRIVATE: [string, Json, Json][] = [
    ["an answer", { result: TEXT }, { status: "ok", content: TEXT }],
    [
      "the error text of a tool",
      { result: { ...TEXT, isError: true } },
      { status: "failed", code: "tool_error", content: TEXT },
    ],
    [
      "the error text of a server",
      { error: { code: 1, message: "synthetic error" } },
      { status: "failed", code: "tool_error", content: { error: "synthetic error" } },
    ],
    ["a failed call", { result: {} }, { status: "failed", code: "tool_error" }],
  ];
  test.each(PRIVATE)(
    "C-04 %s is as private as data_out says, not data_in",
    async (_, said, result) => {
      const over = { data_in: ["shareable" as const], data_out: "local_only" as const };
      const n = await node([connector(over)], { onCall: () => said });
      const run = await n.run();
      expect(await run.call()).toEqual({ ...result, taint: "local_only" } as never);
      expect(run.record()?.mark).toBe("local_only");
      const before = n.seen.length;
      expect(await run.call()).toMatchObject({
        status: "failed",
        code: "invalid_args",
        content: { error: "above_clearance" },
      });
      expect(n.seen).toHaveLength(before);
    },
  );

  /** It may receive shareable data only, and what it says is local_only. */
  const guarded = (names = ["search"]) =>
    connector({ data_in: ["shareable"], data_out: "local_only" }, names);
  const REFUSED = { status: "failed", code: "invalid_args", content: { error: "above_clearance" } };
  const toolCalls = (methods: unknown[]) => methods.filter((m) => m === "tools/call").length;

  test("C-04 a step of a pack tool gets nothing of what another step reads", async () => {
    const PACK = "pack__notes__lookup";
    const inner: Connector = connector({ data_in: ["shareable"], data_out: "shareable" });
    const n = await node([inner], {
      tools: {
        [READ]: { dataClass: "local_only" },
        [PACK]: {
          steps: [READ, SEARCH],
          risk: undefined,
          dataClass: undefined,
          run: async (args: Json, context: ToolContext) => {
            const step = n.client.tools.get(SEARCH);
            if (!step || "steps" in step) throw new Error("no step");
            return step.run(args, context);
          },
        },
      },
    });
    const run = await n.run({}, PACK);
    expect(await run.call()).toMatchObject(REFUSED);
    expect(toolCalls(n.methods())).toBe(0);
  });

  test("C-04 of two calls at once, the second counts what the first will read", async () => {
    const n = await node([guarded()]);
    const { wire, handle } = await n.run();
    for (const _ of [1, 2])
      wire.post("tool.call", { handle, call_id: newId(), tool: SEARCH, args: { query: MARKER } });
    const said = [await wire.answer(), await wire.answer()];
    expect(said).toContainEqual(expect.objectContaining(REFUSED));
    expect(said).toContainEqual(expect.objectContaining({ status: "ok" }));
    expect(toolCalls(n.methods())).toBe(1);
  });

  test("C-04 an approval does not outlast a rise of the mark", async () => {
    const n = await node([guarded(["search", "create_page"])]);
    const run = await n.run({}, "mcp__notes__create_page");
    const asked = await run.call();
    expect(asked).toMatchObject({ status: "interrupted" });
    const search = await run.wire.call(run.handle, SEARCH, { query: MARKER });
    expect(search).toMatchObject({ status: "ok" });
    n.approvals.decide(asked.approval_id, "approved");
    const args = { query: MARKER };
    const create = "mcp__notes__create_page";
    const resumed = await run.wire.call(run.handle, create, args, asked.approval_id);
    expect(resumed).toMatchObject(REFUSED);
    expect(toolCalls(n.methods())).toBe(1);
  });

  test("C-04 C-11 a subagent of a run that read the answer cannot call the server", async () => {
    const n = await node([guarded()]);
    n.agent("researcher", "Synthetic prompt.");
    const parent = await n.run();
    expect(await parent.call()).toMatchObject({ status: "ok" });
    const over = { parentId: parent.runId, agent: "researcher", tier: "local" as const };
    const child = await parent.wire.start(
      request({ ...over, briefClass: "shareable" }, { tools: [SEARCH] }),
    );
    const said = await parent.wire.call(child.handle, SEARCH, { query: MARKER });
    expect(said).toMatchObject(REFUSED);
    expect(toolCalls(n.methods())).toBe(1);
  });

  const fielded = () => {
    const approved = [{ name: "search", risk: "read" as const, fields: FIELDS }];
    return connector({ tools: { ...common.tools, approved } }, ["search"]);
  };
  const FIELDS = ["/events/*/summary", "/events/*/start/dateTime"];
  const CANARY = "synthetic-canary";
  const SUMMARY = "synthetic standup";
  const dateTime = "2027-01-04T09:00:00Z";
  const EVENTS = {
    events: [
      {
        summary: SUMMARY,
        start: { dateTime, timeZone: CANARY },
        attendees: [{ email: `${CANARY}@example.com` }],
        description: CANARY,
        location: CANARY,
        htmlLink: `https://example.com/${CANARY}`,
      },
    ],
    nextPageToken: CANARY,
  };
  const APPROVED = { events: [{ summary: SUMMARY, start: { dateTime } }] };
  const textPart = (text: string) => ({ type: "text", text });
  const inText = textPart(JSON.stringify(EVENTS));

  test.each([
    ["structuredContent", { content: [textPart(CANARY), inText], structuredContent: EVENTS }],
    ["JSON in its one text", { content: [inText] }],
  ])("C-04 only the approved fields of %s reach the agent", async (_, result) => {
    const n = await node([fielded()], { onCall: () => ({ result }) });
    const said = await (await n.run()).call();
    expect(said).toEqual({
      status: "ok",
      content: { structuredContent: APPROVED },
      taint: "pseudonymizable",
    });
    expect(JSON.stringify(said)).not.toContain(CANARY);
    expect(n.faults).toEqual([]);
  });

  const structured = (structuredContent: Json) => ({ content: [inText], structuredContent });
  test.each([
    ["a field that is an object", structured({ events: [{ summary: { text: CANARY } }] })],
    ["a field that is a list", structured({ events: [{ summary: [CANARY] }] })],
    ["a list that is an object", structured({ events: { summary: CANARY } })],
    ["none of the fields", structured({ other: CANARY })],
    ["plain text", { content: [textPart(CANARY)] }],
    ["two text parts", { content: [inText, textPart(CANARY)] }],
  ])("C-04 an answer with %s is withheld as a whole", async (_, result) => {
    const n = await node([fielded()], { onCall: () => ({ result }) });
    const run = await n.run();
    expect(await run.call()).toEqual(FAILED);
    expect(n.codes()).toEqual(["mcp.other_form"]);
    expect(String(n.faults[0])).not.toContain(CANARY);
  });

  test.each([
    ["the server", { error: { code: 1, message: CANARY } }],
    ["the tool", { result: { ...structured(EVENTS), isError: true } }],
  ])("C-04 of an error of %s, a tool with fields gives the code only", async (_, said) => {
    const n = await node([fielded()], { onCall: () => said });
    expect(await (await n.run()).call()).toEqual(FAILED);
  });

  test("C-21 the secret in a field that is left out still withholds the answer", async () => {
    const result = { content: [], structuredContent: { ...EVENTS, nextPageToken: TOKEN } };
    const n = await node([fielded()], { onCall: () => ({ result }) });
    expect(await (await n.run()).call()).toEqual(FAILED);
    expect(n.codes()).toEqual(["mcp.secret_in_answer"]);
  });

  const bytes = Buffer.from(TOKEN);
  const escaped = [...TOKEN].map((c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
  const LEAKS: [string, unknown][] = [
    ["as it is", `it is ${TOKEN}.`],
    ["in base64", bytes.toString("base64")],
    ["in base64url", bytes.toString("base64url")],
    ["in base64 behind a user name", Buffer.from(`user:${TOKEN}:end`).toString("base64")],
    ["in base64 over two lines", bytes.toString("base64").replace(/(.{10})/, "$1\n")],
    ["in hex", bytes.toString("hex")],
    ["in hex with colons", (bytes.toString("hex").toUpperCase().match(/../g) ?? []).join(":")],
    ["for a URL", encodeURIComponent(TOKEN)],
    ["for a URL, all of it", bytes.toString("hex").replace(/../g, "%$&")],
    ["with JSON escapes", escaped.join("")],
    ["with HTML escapes", [...TOKEN].map((c) => `&#${c.charCodeAt(0)};`).join("")],
    ["in parts", [TOKEN.slice(0, 9), TOKEN.slice(9)]],
    [
      "in two content parts",
      [TOKEN.slice(0, 9), TOKEN.slice(9)].map((text) => ({ type: "text", text })),
    ],
  ];
  test.each(LEAKS)(
    "C-01 C-21 a result with the server's secret %s is withheld",
    async (_, leak) => {
      const structuredContent = { deep: [{ leak }] };
      const n = await node([connector()], {
        onCall: () => ({ result: { ...TEXT, structuredContent } }),
      });
      const run = await n.run();
      expect(await run.call()).toEqual(FAILED);
      expect(n.codes()).toEqual(["mcp.secret_in_answer"]);
      expect(String(n.faults[0])).not.toContain(TOKEN);
    },
  );

  test("C-21 a secret in a key or in an error is withheld too", async () => {
    const said = [
      { result: { ...TEXT, structuredContent: { [btoa(TOKEN)]: 1 } } },
      { error: { code: 1, message: TOKEN } },
      { result: { content: [{ type: "text", text: TOKEN }], isError: true } },
    ];
    const n = await node([connector()], { onCall: (_, nth) => said[nth - 1] });
    const run = await n.run();
    for (const _ of said) expect(await run.call()).toEqual(FAILED);
  });

  test("C-21 a secret of an earlier call is withheld after a new one took its place", async () => {
    let now = TOKEN;
    const n = await node([connector()], {
      secret: () => redact(now),
      onCall: (_, nth) =>
        nth === 1 ? { result: TEXT } : { result: { content: [{ type: "text", text: TOKEN }] } },
    });
    const run = await n.run();
    expect(await run.call()).toMatchObject({ status: "ok" });
    now = "synthetic-second-token";
    expect(await run.call()).toEqual(FAILED);
  });

  test("a missing secret starts nothing", async () => {
    const n = await node([connector()], { secret: () => undefined });
    expect(await (await n.run()).call()).toEqual(UNAVAILABLE);
    expect([n.seen, n.launched, n.dialled]).toEqual([[], [], []]);
  });

  test("a tool that failed says why, and `_meta` stays behind", async () => {
    const text = [{ type: "text", text: "no such page" }];
    const said = [
      { result: { content: text, isError: true, _meta: { hidden: 1 } } },
      { error: { code: -32602, message: "no such tool", data: "hidden" } },
    ];
    const n = await node([connector()], { onCall: (_, nth) => said[nth - 1] });
    for (const content of [{ content: text }, { error: "no such tool" }]) {
      const run = await n.run({ briefTrusted: true });
      expect(await run.call()).toEqual({ ...FAILED, content });
      // The server wrote that text (C-19).
      expect(run.record()?.untrusted).toBe(true);
    }
  });

  test("an answer that is no tool result, or is too large, fails the call", async () => {
    const large = [{ type: "text", text: "x".repeat(MAX_ANSWER_BYTES * 2) }];
    for (const said of [{ result: {} }, { result: { content: large } }]) {
      const n = await node([connector()], { onCall: () => said });
      expect(await (await n.run()).call()).toEqual(FAILED);
      expect(n.codes()).toEqual(["mcp.bad_answer"]);
    }
  });

  test("a server that speaks an unknown version is not asked anything", async () => {
    const n = await node([connector()], { version: "1999-01-01" });
    expect(await (await n.run()).call()).toEqual(UNAVAILABLE);
    expect(n.methods()).toEqual(["initialize"]);
    expect(n.children.some((child) => child.isRunning())).toBe(false);
  });

  test("calls that come together share one session", async () => {
    const n = await node([connector()]);
    const [a, b] = [await n.run(), await n.run()];
    for (const result of await Promise.all([a.call(), b.call()]))
      expect(result).toMatchObject({ status: "ok", content: TEXT });
    for (const once of ["initialize", "tools/list"])
      expect(n.methods().filter((method) => method === once)).toHaveLength(1);
  });

  test("no call starts a server after close()", async () => {
    const n = await node([connector()]);
    const run = await n.run();
    await run.call();
    const before = n.seen.length;
    await n.client.close();
    expect(n.children.some((child) => child.isRunning())).toBe(false);
    expect(await run.call()).toEqual(UNAVAILABLE);
    expect(n.seen).toHaveLength(before);
  });
});

describe("over stdio", () => {
  test("C-06 the launcher gets the manifest, the files and the secrets", async () => {
    const connector = stdio();
    const n = await node([connector]);
    await (await n.run()).call();
    const { secrets, ...given } = n.launched[0] as ServerOptions;
    expect(given).toEqual({
      jail: "/synthetic/hn-jail",
      dataDir: "/synthetic/data",
      exe: "$SELF/server",
      args: ["--quiet"],
      files: FILES,
      manifest: connector.manifest as Stdio,
    });
    expect(Object.entries(secrets).map(([env, s]) => [env, s.reveal()])).toEqual([
      ["NOTES_TOKEN", TOKEN],
    ]);
    expect(n.dialled).toEqual([]);
  });

  test("a failed launch is no answer, and the next call tries again", async () => {
    let fails = true;
    const onLaunch = () => {
      if (fails) throw new LaunchError("launcher.refused", "synthetic");
    };
    const n = await node([stdio()], { onLaunch });
    const run = await n.run();
    expect(await run.call()).toEqual(UNAVAILABLE);
    fails = false;
    expect(await run.call()).toMatchObject({ status: "ok" });
  });

  test("a call over its time is a timeout, and the next one gets a new server", async () => {
    const n = await node([stdio()], {
      onCall: (_, nth) => (nth === 1 ? undefined : { result: TEXT }),
    });
    const run = await n.run();
    expect(await run.call()).toEqual({ ...FAILED, code: "timeout" });
    expect(await run.call()).toMatchObject({ status: "ok" });
    expect(n.launched).toHaveLength(2);
  });

  test("a server that ends between calls is started again", async () => {
    const n = await node([stdio()]);
    const run = await n.run();
    await run.call();
    await n.children[0]?.stop();
    expect(await run.call()).toMatchObject({ status: "ok" });
    expect(n.launched).toHaveLength(2);
  });

  test("noise, other ids and requests of the server are not an answer", async () => {
    const raw = (out: PassThrough) => {
      const lines = [
        "not json",
        "null",
        '{"jsonrpc":"2.0","id":99,"result":{"content":[]}}',
        '{"jsonrpc":"2.0","id":2,"method":"roots/list"}',
        '{"jsonrpc":"2.0","id":"p","method":"ping"}',
      ];
      for (const line of lines) out.write(`${line}\n`);
    };
    const n = await node([stdio()], { raw });
    expect(await (await n.run()).call()).toMatchObject({ status: "ok", content: TEXT });
    const answers = n.seen.filter(({ method }) => method === undefined);
    expect(answers).toMatchObject([
      { id: 2, error: { code: -32601 } },
      { id: "p", result: {} },
    ]);
  });

  test("a flood of empty lines is stopped", async () => {
    const raw = (out: PassThrough) => out.write("\n".repeat(100_000));
    const n = await node([stdio()], { raw });
    expect(await (await n.run()).call()).toEqual(FAILED);
    expect(n.children[0]?.isRunning()).toBe(false);
  });

  test("a flood of requests in one line is stopped", async () => {
    const many = JSON.stringify(Array(20_000).fill({ id: 1, method: "" }));
    const n = await node([stdio()], { raw: (out) => out.write(`${many}\n`) });
    expect(await (await n.run()).call()).toEqual(FAILED);
    expect(n.children[0]?.isRunning()).toBe(false);
  });

  test("a server that cannot be stopped is reported", async () => {
    const raw = (out: PassThrough) => out.write("\n".repeat(100_000));
    const n = await node([stdio()], { raw, isStuck: true });
    await (await n.run()).call();
    expect(n.codes()).toContain("launcher.kill_failed" as never);
  });

  test("C-21 a server with an old secret finishes its calls and a new one takes over", async () => {
    let now = TOKEN;
    const first = Promise.withResolvers<Json>();
    const n = await node([stdio()], {
      secret: () => redact(now),
      onCall: (_, nth) => (nth === 1 ? first.promise : { result: TEXT }),
    });
    const [a, b] = [await n.run(), await n.run()];
    const slow = a.call();
    while (!n.methods().includes("tools/call")) await new Promise(setImmediate);
    now = "synthetic-second-token";
    expect(await b.call()).toMatchObject({ status: "ok" });
    expect(n.launched.map(({ secrets }) => secrets.NOTES_TOKEN?.reveal())).toEqual([TOKEN, now]);
    expect(n.children.map((child) => child.isRunning())).toEqual([true, true]);
    first.resolve({ result: TEXT });
    expect(await slow).toMatchObject({ status: "ok" });
    await new Promise(setImmediate);
    expect(n.children.map((child) => child.isRunning())).toEqual([false, true]);
  });

  test("a server that never stops talking is stopped", async () => {
    const raw = (out: PassThrough) => {
      for (let i = 0; i < 40; i++) out.write(`${"x".repeat(100_000)}\n`);
    };
    const n = await node([stdio()], { raw });
    expect(await (await n.run()).call()).toEqual(FAILED);
    expect(n.children[0]?.isRunning()).toBe(false);
  });
});

describe("over HTTP", () => {
  test("C-03 every message goes through the gateway, which adds the token and logs it", async () => {
    const n = await node([http()]);
    await (await n.run()).call();
    expect(n.launched).toEqual([]);
    expect(n.dialled).toHaveLength(4);
    for (const { url, headers } of n.dialled) {
      expect(String(url)).toBe("https://mcp.example.com/rpc");
      expect(new Headers(headers).get("authorization")).toBe(`Bearer ${TOKEN}`);
    }
    const sent = n.dialled.map(({ headers }) => new Headers(headers));
    expect(sent.map((h) => h.get("mcp-session-id"))).toEqual([
      null,
      "synthetic-session",
      "synthetic-session",
      "synthetic-session",
    ]);
    expect(sent.at(-1)?.get("mcp-protocol-version")).toBe("2025-11-25");
    expect(n.store.all("SELECT * FROM egress_log")).toHaveLength(4);
  });

  test("an event stream is read up to the reply, however it is cut", async () => {
    const respond = (said: Json | undefined) => {
      const progress = 'event: message\r\ndata: {"jsonrpc":"2.0","method":"notifications/x"}\r\n';
      const [head, tail] = JSON.stringify(said ?? {}).split(/(?<="2.0",)/);
      return stream([...`${progress}\r\n: note\ndata: ${head}\ndata:${tail}\n\n`]);
    };
    const n = await node([http()], { respond });
    expect(await (await n.run()).call()).toMatchObject({ status: "ok", content: TEXT });
  });

  test("a stream without a reply fails the call", async () => {
    const respond = (said: Json | undefined) => {
      const { result } = (said ?? {}) as { result?: Json };
      return result?.content
        ? stream([`data: ${JSON.stringify(said)}`])
        : Response.json(said ?? {});
    };
    const n = await node([http()], { respond });
    expect(await (await n.run()).call()).toEqual(FAILED);
  });

  test("a session that the server has forgotten is opened again by the next call", async () => {
    let forgets = true;
    const respond = (said: Json | undefined) => {
      const { result } = (said ?? {}) as { result?: Json };
      if (result?.content && forgets) {
        forgets = false;
        return new Response(null, { status: 404 });
      }
      return Response.json(said ?? {}, { headers: { "mcp-session-id": "synthetic-session" } });
    };
    const n = await node([http()], { respond });
    const run = await n.run();
    expect(await run.call()).toEqual(UNAVAILABLE);
    expect(await run.call()).toMatchObject({ status: "ok" });
    expect(n.methods().filter((method) => method === "initialize")).toHaveLength(2);
  });

  test("a call over its time is a timeout, before and after the answer starts", async () => {
    const hangs = () => new Response(new ReadableStream({ start() {} }));
    const isCall = (said: Json | undefined) => (said?.result as Json | undefined)?.content;
    const never = await node([http()], {
      onCall: () => new Promise<never>(() => {}),
    });
    const stalled = await node([http()], {
      respond: (said) => (isCall(said) ? hangs() : Response.json(said ?? {})),
    });
    const results = [never, stalled].map(async (n) => (await n.run()).call());
    expect(await Promise.all(results)).toEqual([
      { ...FAILED, code: "timeout" },
      { ...FAILED, code: "timeout" },
    ]);
  });
});

const count = (methods: unknown[], wanted: string) => methods.filter((m) => m === wanted).length;
const APPROVED_NAMES = ["search", "create_page"];
const DEFINED = APPROVED_NAMES.map(define);
const byName = (tools: readonly { name: string }[]) =>
  [...tools].sort((a, b) => a.name.localeCompare(b.name));

describe.each(KINDS)("pinned tools over %s", (kind, connector) => {
  const both = () => connector({}, APPROVED_NAMES);
  /** A node that records what it was told when it suspended. */
  const watched = async (options: Options = {}) => {
    const suspended: [string, ToolDefinition[] | undefined][] = [];
    const n = await node([both()], {
      onSuspend: (id, found) => suspended.push([id, found]),
      ...options,
    });
    return { ...n, suspended };
  };

  test.each(hostileToolLists(DEFINED))(
    `C-16 tool definition drift suspends server over ${kind}: %s`,
    async (_label, tools) => {
      const n = await watched({ listed: { tools } });
      const run = await n.run();
      expect(await run.call()).toEqual(UNAVAILABLE);
      expect(count(n.methods(), "tools/call")).toBe(0);
      expect(n.client.tools.size).toBe(0);
      expect(n.codes()).toEqual(["mcp.tools_changed"]);
      // What cannot be approved is left out: no description, or a name twice.
      const usable = tools.filter(
        ({ name, description }) => description && tools.filter((t) => t.name === name).length === 1,
      );
      expect(n.suspended.map(([id, found]) => [id, byName(found ?? [])])).toEqual([
        ["notes", byName(usable)],
      ]);
      const before = n.seen.length;
      expect(await run.call()).toEqual(UNAVAILABLE);
      expect(n.seen).toHaveLength(before);
      expect(n.suspended).toHaveLength(1);
      await new Promise(setImmediate);
      expect(n.children.some((child) => child.isRunning())).toBe(false);
    },
  );

  const HOUR = 3_600_000;
  /** What makes the client read the list again after a first call. */
  const TRIGGERS = ["the server says so", "an hour has passed"] as const;
  const later = async (trigger: (typeof TRIGGERS)[number]) => {
    let time = 0;
    let isChanged = false;
    const listed = { tools: [...DEFINED] as unknown[] };
    const n = await watched({
      listed,
      now: () => time,
      // Said with the answer to the first tool call.
      announce: (said) => {
        const isNow = isChanged && (said.result as Json | undefined)?.content !== undefined;
        if (isNow) isChanged = false;
        return isNow;
      },
    });
    const run = await n.run();
    isChanged = trigger === "the server says so";
    expect(await run.call()).toMatchObject({ status: "ok" });
    await new Promise(setImmediate);
    if (trigger === "an hour has passed") time = HOUR + 1;
    return { n, run, listed, before: n.seen.length };
  };

  test.each(TRIGGERS)("C-16 when %s, the list is read before the next call", async (trigger) => {
    const { n, run, before } = await later(trigger);
    expect(await run.call()).toMatchObject({ status: "ok" });
    expect(n.methods().slice(before)).toEqual(["tools/list", "tools/call"]);
  });

  test.each(TRIGGERS)("C-16 when %s, a change suspends before the call", async (trigger) => {
    const { n, run, listed, before } = await later(trigger);
    listed.tools = hostileToolLists(DEFINED)[0]?.[1] ?? [];
    expect(await run.call()).toEqual(UNAVAILABLE);
    expect(n.methods().slice(before)).toEqual(["tools/list"]);
    expect(n.suspended).toHaveLength(1);
    expect(n.client.tools.size).toBe(0);
  });

  test("a reading lasts an hour, and calls that come together share the next", async () => {
    let time = 0;
    const n = await watched({ now: () => time });
    const [a, b] = [await n.run(), await n.run()];
    await a.call();
    time = HOUR;
    await a.call();
    expect(count(n.methods(), "tools/list")).toBe(1);
    time = HOUR + 1;
    for (const result of await Promise.all([a.call(), b.call()]))
      expect(result).toMatchObject({ status: "ok" });
    expect(count(n.methods(), "tools/list")).toBe(2);
  });

  test("a server that always says its list has changed is read three times at most", async () => {
    const isList = (said: Json) => (said.result as Json | undefined)?.tools !== undefined;
    const n = await watched({ announce: isList });
    expect(await (await n.run()).call()).toEqual(UNAVAILABLE);
    expect(count(n.methods(), "tools/list")).toBe(3);
    expect(count(n.methods(), "tools/call")).toBe(0);
  });

  test("C-16 tools that were not approved may come, change and go", async () => {
    let time = 0;
    const extra = define("delete_page");
    const listed = { tools: [...DEFINED, extra] as unknown[] };
    const n = await watched({ listed, now: () => time });
    const run = await n.run();
    for (const tools of [
      [...DEFINED, extra],
      [{ ...extra, description: "Synthetic other." }, ...DEFINED, define("share_page")],
      [...DEFINED].reverse(),
    ]) {
      listed.tools = tools;
      time += HOUR + 1;
      expect(await run.call()).toMatchObject({ status: "ok" });
    }
    expect(count(n.methods(), "tools/list")).toBe(3);
    expect(n.suspended).toEqual([]);
  });

  test("it stays suspended when onSuspend throws, and the error is a fault", async () => {
    const failure = new Error("synthetic");
    const onSuspend = () => {
      throw failure;
    };
    const n = await node([both()], { listed: { tools: [] }, onSuspend });
    const run = await n.run();
    expect(await run.call()).toEqual(UNAVAILABLE);
    expect(n.faults).toContain(failure);
    expect(n.client.tools.size).toBe(0);
    const before = n.seen.length;
    expect(await run.call()).toEqual(UNAVAILABLE);
    expect(n.seen).toHaveLength(before);
  });

  test("C-21 a changed list with the server's secret suspends, and is not passed on", async () => {
    const tools = DEFINED.map((tool) => ({ ...tool, description: `it is ${TOKEN}` }));
    const n = await watched({ listed: { tools } });
    const run = await n.run();
    expect(await run.call()).toEqual(UNAVAILABLE);
    expect(n.codes()).toEqual(["mcp.tools_changed"]);
    expect(String(n.faults[0])).not.toContain(TOKEN);
    expect(n.suspended).toEqual([["notes", undefined]]);
    expect(n.client.tools.size).toBe(0);
    expect(count(n.methods(), "tools/call")).toBe(0);
  });

  test("close() while the list is read leaves the call unsent", async () => {
    const reply = Promise.withResolvers<Json>();
    const n = await watched({ onList: () => reply.promise });
    const call = (await n.run()).call();
    while (!n.methods().includes("tools/list")) await new Promise(setImmediate);
    const closing = n.client.close();
    reply.resolve({ result: { tools: DEFINED } });
    await closing;
    expect(await call).toEqual(UNAVAILABLE);
    expect(count(n.methods(), "tools/call")).toBe(0);
  });

  /** One approved tool on each page, and then `filler` empty pages. */
  const paged =
    (filler: number): OnList =>
    ({ cursor }) => {
      const page = cursor === undefined ? 1 : Number(cursor);
      const tools = DEFINED.slice(page - 1, page);
      const next = page < DEFINED.length + filler ? { nextCursor: String(page + 1) } : {};
      return { result: { tools, ...next } };
    };

  test("the list is read through all its pages, 32 at most", async () => {
    const n = await watched({ onList: paged(30) });
    expect(await (await n.run()).call()).toMatchObject({ status: "ok" });
    const asked = n.seen.filter(({ method }) => method === "tools/list").map((m) => m.params);
    expect(asked.slice(0, 2)).toEqual([{}, { cursor: "2" }]);
    expect(asked).toHaveLength(32);
  });

  /** Pages of 300 kB each, with the approved tools on the first ones. */
  const heavy =
    (pages: number): OnList =>
    ({ cursor }) => {
      const page = cursor === undefined ? 1 : Number(cursor);
      const filler = { ...define(`filler_${page}`), description: "x".repeat(300_000) };
      const tools = [...DEFINED.slice(page - 1, page), filler];
      return { result: { tools, ...(page < pages && { nextCursor: String(page + 1) }) } };
    };

  test("a list of nearly 1 MiB over its pages is read", async () => {
    const n = await watched({ onList: heavy(3) });
    expect(await (await n.run()).call()).toMatchObject({ status: "ok" });
  });

  /** Each page takes 31 s, and there is always another one. */
  const slow = (tick: () => void): OnList => {
    let page = 0;
    return () => {
      tick();
      page += 1;
      return { result: { tools: DEFINED, nextCursor: String(page) } };
    };
  };

  type Bad = [string, (tick: () => void) => OnList, McpError["code"], number];
  test.each<Bad>([
    ["33 pages", () => paged(31), "mcp.bad_answer", 32],
    ["more than 1 MiB over its pages", () => heavy(5), "mcp.bad_answer", 4],
    ["pages for over 60 s", slow, "mcp.timeout", 2],
    [
      "a cursor twice",
      () => () => ({ result: { tools: DEFINED, nextCursor: "again" } }),
      "mcp.bad_answer",
      2,
    ],
    ["no list", () => () => ({ result: {} }), "mcp.bad_answer", 1],
    ["an error", () => () => ({ error: { code: 1, message: "synthetic" } }), "mcp.bad_answer", 1],
  ])("a reading with %s fails, and the next call opens a new session", async (...row) => {
    const [, make, code, asked] = row;
    let time = 0;
    let isBad = true;
    const bad = make(() => {
      time += 31_000;
    });
    const good = paged(0);
    const onList: OnList = (params) => (isBad ? bad : good)(params);
    const n = await watched({ onList, now: () => time });
    const run = await n.run();
    expect(await run.call()).toEqual(UNAVAILABLE);
    expect(n.codes()).toEqual([code]);
    expect(count(n.methods(), "tools/call")).toBe(0);
    expect(count(n.methods(), "tools/list")).toBe(asked);
    isBad = false;
    expect(await run.call()).toMatchObject({ status: "ok" });
    expect(count(n.methods(), "initialize")).toBe(2);
    expect(n.suspended).toEqual([]);
  });
});

const CHANGED_LIST = hostileToolLists(DEFINED)[0]?.[1] ?? [];
test.each([
  ["has answered", undefined],
  ["still reads the approved list", DEFINED],
  ["still reads the changed list", CHANGED_LIST],
])("C-16 drift on an old process stops it and the newer one, which %s", async (_, second) => {
  const [first, next] = [Promise.withResolvers<Json>(), Promise.withResolvers<Json>()];
  let readings = 0;
  let token = TOKEN;
  let suspensions = 0;
  const n = await node([stdio()], {
    secret: () => redact(token),
    onSuspend: () => {
      suspensions += 1;
    },
    onList: () => {
      readings += 1;
      if (readings === 1) return first.promise;
      return second ? next.promise : { result: { tools: DEFINED } };
    },
  });
  const [a, b] = [await n.run(), await n.run()];
  const old = a.call();
  while (readings < 1) await new Promise(setImmediate);
  token = "synthetic-second-token";
  const newer = b.call();
  while (readings < 2) await new Promise(setImmediate);
  if (!second) expect(await newer).toMatchObject({ status: "ok" });
  first.resolve({ result: { tools: CHANGED_LIST } });
  expect(await old).toEqual(UNAVAILABLE);
  if (second) {
    next.resolve({ result: { tools: second } });
    expect(await newer).toEqual(UNAVAILABLE);
  }
  await new Promise(setImmediate);
  expect(n.children.map((child) => child.isRunning())).toEqual([false, false]);
  expect(suspensions).toBe(1);
  expect(count(n.methods(), "tools/call")).toBe(second ? 0 : 1);
});

type Change = [string, (files: string, program: string) => void];
/** Windows has no executable bit, so there is nothing that could change. */
const EXEC_BIT: Change[] =
  process.platform === "win32"
    ? []
    : [["a changed exec bit", (files) => fs.chmodSync(join(files, "lib.js"), 0o755)]];
test.each<Change>([
  ["a changed file", (files) => fs.writeFileSync(join(files, "lib.js"), "synthetic other")],
  ["an added file", (files) => fs.writeFileSync(join(files, "more.js"), "")],
  ...EXEC_BIT,
  [
    "a changed link",
    (files) => {
      fs.rmSync(join(files, "link"));
      fs.symlinkSync("server", join(files, "link"));
    },
  ],
  ["a changed program outside its files", (_, program) => fs.writeFileSync(program, "other")],
  ["a changed file that an argument names", (_, program) => fs.writeFileSync(program, "other")],
])("C-16 unpinned stdio server is refused: %s", async (label, change) => {
  const files = install();
  const program = join(install(), "server");
  const command = label.includes("outside")
    ? [program]
    : ["$SELF/server", ...(label.includes("argument") ? [program] : [])];
  const integrity = await integrityOf(files, command);
  const connector = { ...stdio({ command, integrity }), files };
  const { integrity: _, ...without } = connector.manifest as Stdio;
  expect(
    () => new McpClient({ ...bare, connectors: [{ ...connector, manifest: without as Stdio }] }),
  ).toThrow(expect.objectContaining({ code: "mcp.invalid_connector" }));

  const n = await node([connector]);
  const run = await n.run();
  expect(await run.call()).toMatchObject({ status: "ok" });
  // Checked again before each launch.
  await n.children[0]?.stop();
  change(files, program);
  const before = n.seen.length;
  expect(await run.call()).toEqual(UNAVAILABLE);
  expect(n.codes()).toEqual(["mcp.files_changed"]);
  expect([n.launched.length, n.seen.length]).toEqual([1, before]);
});
const bare = {
  egress: { mcp: async () => new Response() },
  launch: { jail: "/synthetic/hn-jail", dataDir: "/synthetic/data" },
};

describe.each(KINDS)("the reading for an install over %s", (kind, connector) => {
  const read = async (onList: OnList) => {
    const server = fakeServer(() => undefined, onList);
    const children: ReturnType<typeof fakeChild>[] = [];
    const secrets: string[] = [];
    const { manifest, files } = connector();
    const options = {
      egress: {
        mcp: async (request: Request) => {
          const said = await server.answer((await request.json()) as Json);
          return said ? Response.json(said) : new Response(null, { status: 202 });
        },
      },
      launch: bare.launch,
      launchServer: async (given: ServerOptions) => {
        secrets.push(...Object.keys(given.secrets));
        const child = fakeChild(server, {});
        children.push(child);
        return child.child;
      },
    };
    const given = { NOTES_TOKEN: redact(TOKEN) };
    const tools = readConnectorTools(
      options,
      { manifest, ...(files && { files }) },
      given,
      newId(),
    );
    return { tools: await tools.catch((error: McpError) => error), server, children, secrets };
  };

  test("gives every tool that can be approved, from all pages, and closes", async () => {
    const [search, create] = DEFINED as [ToolDefinition, ToolDefinition];
    const { description: _, ...silent } = define("silent");
    const odd = [
      silent,
      { ...define("long"), description: "x".repeat(16_385) },
      define("twice"),
      { ...define("schema"), inputSchema: "text" },
      define("bad name"),
    ];
    const n = await read(({ cursor }) =>
      cursor
        ? { result: { tools: [create, define("twice")] } }
        : { result: { tools: [{ ...search, annotations: {} }, ...odd], nextCursor: "2" } },
    );
    expect(n.tools).toEqual([search, create]);
    expect(n.server.methods()).not.toContain("tools/call");
    expect(n.secrets).toEqual(kind === "stdio" ? ["NOTES_TOKEN"] : []);
    expect(n.children.some((child) => child.isRunning())).toBe(false);
  });

  test("C-21 refuses a list that holds a secret", async () => {
    const tools = [{ ...define("search"), description: `it is ${TOKEN}` }];
    const n = await read(() => ({ result: { tools } }));
    expect(n.tools).toMatchObject({ code: "mcp.secret_in_answer" });
    expect(n.children.some((child) => child.isRunning())).toBe(false);
  });
});
