// hn setup, with a scripted prompt, a scripted llama-server and a scripted cloud provider. Nothing leaves the machine.
import { afterEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLogger } from "@hn/log";
import type { ModelRouting } from "@hn/spec-schema";
import { serveModel } from "@hn/testkit";
import { validate } from "@hn/validate";
import shipped from "../../config/model-routing.default.json";
import { type Dial, EgressError, type Outbound } from "../egress/index";
import { Vault } from "../vault/index";
import { runCli } from "./index";
import { openLog, openNode } from "./node";

const KEY = "sk-canary-zzqqzzqq1234"; // gitleaks:allow (made-up test value)
const NEW_KEY = "sk-canary-newnewnew5678"; // gitleaks:allow (made-up test value)
const SAID = "zzserversaidqqqq";
const URL1 = "https://api.example.com/v1";
// kind, name, address, small, 2 prices, large, 2 prices, window, week, private model, key
const CLOUD = ["cloud", "acme", URL1, "small-x", "1", "2", "large-x", "3", "4", "5", "20", "", KEY];
const cloud = (change: Record<number, string> = {}) => CLOUD.map((a, i) => change[i] ?? a);
const ROUTING = "model-routing.json";
const PROVIDERS = "model-providers.json";
const SETTINGS = "settings.json";
const LAST = /(^|\n)Start hostd with: hn$/;
const log = createLogger({ sink: () => {}, now: () => 0 });
const keys = { newKey: "file" as const, credentials: [] };
const dirs: string[] = [];
const stops: (() => unknown)[] = [];
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});
function dataDir(): string {
  const dir = fs.mkdtempSync(join(tmpdir(), "hn-setup-"));
  dirs.push(dir);
  return dir;
}
async function model() {
  const server = await serveModel();
  stops.push(server.stop);
  return server;
}
const chat = () =>
  Response.json({
    choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }],
    usage: { prompt_tokens: 1, completion_tokens: 1 },
  });

interface Options {
  args?: string[];
  port?: number;
  /** HN_NODE_KEY_PLACE; empty counts as unset. */
  place?: string;
  answer?: () => Response;
  /** The answers come from a pipe. */
  isPiped?: boolean;
  stop?: AbortSignal;
  onAsk?: (question: string) => void;
}
/** Runs `hn setup`. The answers are given in order, then the input has ended. */
async function setup(
  dir: string,
  answers: string[],
  { args = [], port, place = "file", answer = chat, isPiped = false, stop, onAsk }: Options = {},
) {
  const asked: { question: string; isHidden: boolean }[] = [];
  const out: string[] = [];
  const err: string[] = [];
  const calls: Outbound[] = [];
  const left = [...answers];
  let isOver = false;
  const prompt = {
    isTerminal: !isPiped,
    async ask(question: string, isHidden = false) {
      if (isOver) throw new Error("asked again after the input had ended");
      asked.push({ question, isHidden });
      onAsk?.(question);
      if (stop?.aborted) return new Promise<undefined>(() => {});
      const next = left.shift();
      isOver = next === undefined;
      return next;
    },
    close() {},
  };
  const dialRemote: Dial = async (request) => {
    calls.push(request);
    return answer();
  };
  const env = {
    HN_DATA_DIR: dir,
    HN_NODE_KEY_PLACE: place,
    ...(port !== undefined && { HN_LLAMA_PORT: String(port) }),
  };
  const io = {
    env,
    out: (line: string) => void out.push(line),
    err: (line: string) => void err.push(line),
    stop: stop ?? new AbortController().signal,
    prompt,
    dialRemote,
  };
  const code = await runCli(["setup", ...args], io);
  const all = [...out, ...err, ...asked.map((a) => a.question)].join("\n");
  return { code, out: out.join("\n"), err: err.join("\n"), all, asked, calls };
}

const read = (dir: string, name: string) =>
  fs.existsSync(join(dir, name)) ? fs.readFileSync(join(dir, name), "utf8") : undefined;
const files = (dir: string) => [read(dir, ROUTING), read(dir, PROVIDERS)];
const routingOf = (dir: string) => JSON.parse(read(dir, ROUTING) ?? "null") as ModelRouting;
const providersOf = (dir: string) => JSON.parse(read(dir, PROVIDERS) ?? "null");
async function opened<T>(dir: string, look: (base: Awaited<ReturnType<typeof openLog>>) => T) {
  const base = await openLog({ dataDir: dir, log, keys });
  try {
    return await look(base);
  } finally {
    base.close();
  }
}
/** The name of a key: it holds the address that the key was given for. */
const refOf = (url: string) =>
  `provider/acme-${createHash("sha256").update(url).digest("hex").slice(0, 16)}`;
const NAME = (url = URL1) => expect.stringMatching(new RegExp(`^${refOf(url)}-[0-9a-f]{8}$`));
/** The only key in the vault, if it is for this address. */
const stored = (dir: string, url = URL1) =>
  opened(dir, async ({ store, keys }) => {
    const refs = store.all("SELECT ref FROM vault").map(({ ref }) => String(ref));
    if (refs.length > 1) throw new Error("more than one key");
    const ref = refs.find((name) => name.startsWith(refOf(url)));
    return ref && (await Vault.open(store, keys)).get(ref)?.reveal();
  });

const settingsOf = (dir: string) => JSON.parse(read(dir, SETTINGS) ?? "null");
/** The files of a finished setup: the given ones and the settings, private, valid and active, and no draft beside them. */
function expectFiles(dir: string, names: string[]) {
  const found = fs.readdirSync(dir).filter((name) => !/^(node|lock)\.db/.test(name));
  const all = [...names, SETTINGS];
  expect(found.sort()).toEqual([...all].sort());
  for (const name of all) {
    if (process.platform !== "win32") expect(fs.statSync(join(dir, name)).mode & 0o777).toBe(0o600);
  }
  expect(validate("model-routing", routingOf(dir)).ok).toBe(true);
  expect(routingOf(dir).status).toBe("active");
}

const KEY_IN_FILE = expect.stringMatching(/^\{[^\n]*"vault\.key_in_file"\}$/);

describe("hn setup", () => {
  test("local: writes an active routing, calls the model once and says how to start hostd", async () => {
    const llm = await model();
    const dir = dataDir();
    const said = await setup(dir, ["local", "  qwen-example ", String(llm.port)]);
    expect([said.code, said.err, said.asked.length]).toEqual([0, KEY_IN_FILE, 3]);
    expectFiles(dir, [ROUTING]);
    const { tiers, jobs, maxBudget, maxWeeklyBudget } = routingOf(dir);
    expect(tiers.local.models.text).toBe("local:qwen-example");
    expect([jobs.main_agent?.tier, jobs.subagent_default?.tier]).toEqual(["local", "local"]);
    expect([maxBudget, maxWeeklyBudget]).toEqual([0, 0]);
    expect(llm.requests).toHaveLength(1);
    expect(said.calls).toEqual([]);
    expect(said.out).toContain(`on port ${llm.port} of this machine`);
    expect(said.out).toContain(`all data, also private`);
    expect(said.out).toContain(`The setup is stored in ${dir}.`);
    expect(said.out).toMatch(LAST);
    expect(settingsOf(dir)).toEqual({ llamaServerPort: llm.port, nodeKeyPlace: "file" });
    expect(read(dir, SETTINGS)?.endsWith("\n")).toBe(true);
  });

  test("an empty port means HN_LLAMA_PORT", async () => {
    const llm = await model();
    const said = await setup(dataDir(), ["local", "qwen-example", ""], { port: llm.port });
    expect([said.code, llm.requests.length]).toEqual([0, 1]);
  });

  test("an empty port without HN_LLAMA_PORT means 8080", async () => {
    const said = await setup(dataDir(), ["local", "qwen-example", ""]);
    expect(said.asked[2]?.question).toContain("[8080]");
    expect(said.out).toContain("port 8080 of this machine");
  });

  test("local: no server on the port exits 1, names the port and stores nothing", async () => {
    const gone = await serveModel();
    await gone.stop();
    const dir = dataDir();
    const said = await setup(dir, ["local", "qwen-example", String(gone.port)]);
    expect(said.code).toBe(1);
    expect(said.err).toContain(String(gone.port));
    expect([...files(dir), read(dir, SETTINGS)]).toEqual([undefined, undefined, undefined]);
  });

  test("C-26 local: a server's error body is not repeated", async () => {
    const llm = await serveModel({ failure: SAID });
    stops.push(llm.stop);
    const said = await setup(dataDir(), ["local", "qwen-example", String(llm.port)]);
    expect(said.code).toBe(1);
    expect(said.all).not.toContain(SAID);
  });

  test("cloud: writes routing and providers, stores the key and calls the small model once", async () => {
    const dir = dataDir();
    const said = await setup(dir, CLOUD);
    expect([said.code, said.err, said.asked.length]).toEqual([0, KEY_IN_FILE, 13]);
    expect(said.asked.map((a) => a.isHidden)).toEqual(CLOUD.map((a) => a === KEY));
    expectFiles(dir, [ROUTING, PROVIDERS]);
    const { tiers, jobs, maxBudget, maxWeeklyBudget } = routingOf(dir);
    expect([tiers.small.provider, tiers.small.models.text]).toEqual(["acme", "cloud:small-x"]);
    expect([tiers.large.provider, tiers.large.models.text]).toEqual(["acme", "cloud:large-x"]);
    expect(tiers.small.pricePerMtokUsd).toEqual({ input: 1, output: 2 });
    expect(tiers.large.pricePerMtokUsd).toEqual({ input: 3, output: 4 });
    expect([jobs.main_agent?.tier, maxBudget, maxWeeklyBudget]).toEqual(["small", 5, 20]);
    expect(providersOf(dir)).toEqual({ acme: { url: URL1, secretRef: NAME() } });
    expect(await stored(dir)).toBe(KEY);
    expect(said.calls.map((c) => [c.url.href, c.headers.authorization])).toEqual([
      [`${URL1}/chat/completions`, `Bearer ${KEY}`],
    ]);
    expect(JSON.parse(new TextDecoder().decode(said.calls[0]?.body)).model).toBe("small-x");
    for (const word of [dir, "vault", "Start"]) expect(said.out).toContain(word);
  });

  test("cloud: no large model means the small one and its prices; a private model is local", async () => {
    const dir = dataDir();
    const llm = await model();
    const answers = [...CLOUD.slice(0, 6), "", "5", "20", "private-x", String(llm.port), KEY];
    const said = await setup(dir, answers);
    expect([said.code, said.asked.length]).toEqual([0, answers.length]);
    const { tiers } = routingOf(dir);
    expect(tiers.large.models.text).toBe("cloud:small-x");
    expect(tiers.large.pricePerMtokUsd).toEqual({ input: 1, output: 2 });
    expect(tiers.local.models.text).toBe("local:private-x");
    expect(said.out).toMatch(LAST);
    expect(settingsOf(dir)).toEqual({ llamaServerPort: llm.port, nodeKeyPlace: "file" });
    // Each of the two servers.
    expect([llm.requests.length, said.calls.length]).toEqual([1, 1]);
  });

  test.each([
    ["no window budget", { 9: "" }, [0, 20]],
    ["no week budget", { 10: "" }, [5, 0]],
  ] as const)(
    "cloud with %s makes no call and says that paid calls are off",
    async (_, change, want) => {
      const dir = dataDir();
      const said = await setup(dir, cloud(change));
      expect([said.code, said.calls.length]).toEqual([0, 0]);
      expect([routingOf(dir).maxBudget, routingOf(dir).maxWeeklyBudget]).toEqual([...want]);
      expect(said.all).toMatch(/with a price are off/);
    },
  );

  const failure = (status: number) => () => Response.json({ error: { message: SAID } }, { status });
  const thrown = (code: "egress.unreachable" | "egress.address_refused") => () => {
    throw new EgressError(code, "scripted");
  };
  test.each([
    ["400", failure(400), [/credit/i, /limit/i, /workspace/i, /model/i]],
    ["401", failure(401), [/key/i]],
    ["404", failure(404), [/model/i, /address/i]],
    ["429", failure(429), [/limit|credit/i]],
    ["500", failure(500), [/provider/i]],
    ["no chat answer", () => Response.json({ hello: SAID }), [/answer/i]],
    ["unreachable", thrown("egress.unreachable"), [/reach|connect/i]],
    ["refused address", thrown("egress.address_refused"), [/address/i]],
  ] as const)(
    "C-26 cloud check, %s: exit 1, nothing is stored, explained",
    async (_, answer, words) => {
      const dir = dataDir();
      const said = await setup(dir, CLOUD, { answer });
      expect([said.code, said.calls.length]).toEqual([1, 1]);
      for (const word of words) expect(said.err).toMatch(word);
      expect(said.all).not.toContain(SAID);
      expect([...files(dir), read(dir, SETTINGS)]).toEqual([undefined, undefined, undefined]);
      expect(await stored(dir)).toBeUndefined();
    },
  );

  test.each([
    ["the kind", 0, "maybe"],
    ["a provider name with a space", 1, "Bad Name"],
    ["a long provider name", 1, "x".repeat(65)],
    ["an http address", 2, "http://api.example.com/v1"],
    ["an IP address", 2, "https://192.0.2.1/v1"],
    ["a user in the address", 2, "https://user@api.example.com/v1"],
    ["a price that is no number", 4, "cheap"],
    ["a negative price", 5, "-1"],
    ["a negative budget", 9, "-1"],
    ["a negative week budget", 10, "-1"],
    ["an empty first key", 12, ""],
    ["C-21 a key with a space", 12, "zzspaced zzkey"],
    ["C-21 a key with a control character", 12, "zzspaced\u0007zzkey"],
  ] as const)("asks again after %s", async (_, at, bad) => {
    const dir = dataDir();
    const said = await setup(dir, [...CLOUD.slice(0, at), bad, ...CLOUD.slice(at)]);
    expect([said.code, said.asked.length]).toEqual([0, CLOUD.length + 1]);
    expect(said.err).not.toBe("");
    expect(said.all).not.toContain("zzspaced");
    expect(providersOf(dir).acme.url).toBe(URL1);
    expect(await stored(dir)).toBe(KEY);
  });

  test.each(["70000", "abc"])("asks again after the port %s", async (bad) => {
    const llm = await model();
    const said = await setup(dataDir(), ["local", "qwen-example", bad, String(llm.port)]);
    expect([said.code, said.asked.length]).toEqual([0, 4]);
  });

  // One test for each, because together they take longer than a test may on a slow disk.
  test.each([...CLOUD.keys()])(
    "input that ends after %i answers changes nothing",
    async (count) => {
      const dir = dataDir();
      const said = await setup(dir, CLOUD.slice(0, count));
      expect([said.code, said.asked.length]).toEqual([1, count + 1]);
      expect(said.err).toMatch(/nothing was changed/i);
      expect([...files(dir), await stored(dir)]).toEqual([undefined, undefined, undefined]);
    },
  );

  test.each([
    ["another model", { 3: "other-x", 12: NEW_KEY }, ["n"]],
    ["another address", { 2: "https://api.example.test/v1", 12: NEW_KEY }, [""]],
  ] as const)(
    "C-21 a replacement that is not confirmed (%s) changes nothing",
    async (_, change, replies) => {
      const dir = dataDir();
      await setup(dir, CLOUD);
      const before = files(dir);
      const answers = cloud(change);
      const said = await setup(dir, [...answers, ...replies]);
      expect([said.code, said.asked.length, said.calls.length]).toEqual([
        1,
        13 + replies.length,
        0,
      ]);
      expect(files(dir)).toEqual(before);
      expect(await stored(dir)).toBe(KEY);
    },
  );

  test.each(["y", "yes"])("%s replaces a setup that would change", async (reply) => {
    const dir = dataDir();
    await setup(dir, CLOUD);
    const said = await setup(dir, [...cloud({ 3: "other-x" }), reply]);
    expect([said.code, said.asked.length]).toEqual([0, 14]);
    expect(routingOf(dir).tiers.small.models.text).toBe("cloud:other-x");
  });

  test("C-21 an empty key keeps the stored one for the same address, and nothing is asked twice", async () => {
    const dir = dataDir();
    await setup(dir, CLOUD);
    const said = await setup(dir, cloud({ 12: "" }));
    expect([said.code, said.asked.length]).toEqual([0, CLOUD.length]);
    expect(said.calls[0]?.headers.authorization).toBe(`Bearer ${KEY}`);
    expect(await stored(dir)).toBe(KEY);
  });

  test("C-21 an empty key is refused when the address differs from the stored one", async () => {
    const dir = dataDir();
    await setup(dir, CLOUD);
    const other = "https://api.example.test/v1";
    const said = await setup(dir, [...cloud({ 2: other, 12: "" }), NEW_KEY, "y"]);
    expect([said.code, said.asked.length]).toEqual([0, 15]);
    expect(said.calls.map((c) => c.headers.authorization)).toEqual([`Bearer ${NEW_KEY}`]);
    expect(await stored(dir, other)).toBe(NEW_KEY);
    // The key for the address before is gone.
    expect(await stored(dir)).toBeUndefined();
    expect(said.out).toContain("is deleted");
  });

  test("C-21 a change that cannot be written leaves no key for another address, and is explained", async () => {
    const dir = dataDir();
    await setup(dir, CLOUD);
    const [routing, providers] = files(dir);
    const other = "https://api.example.test/v1";
    // A directory in the place of the file: the rename onto it fails.
    const inTheWay = (question: string) => {
      if (!question.includes("Replace the setup")) return;
      fs.rmSync(join(dir, PROVIDERS));
      fs.mkdirSync(join(dir, PROVIDERS));
    };
    const said = await setup(dir, [...cloud({ 2: other, 12: NEW_KEY }), "y"], { onAsk: inTheWay });
    expect([said.code, said.calls.length]).toEqual([78, 0]);
    expect(said.err).toContain(PROVIDERS);
    expect(read(dir, ROUTING)).toBe(routing);
    // What the old file names is still the old key.
    expect(JSON.parse(providers ?? "").acme.secretRef).toEqual(NAME());
    expect(await stored(dir)).toBe(KEY);
    expect(fs.readdirSync(dir).filter((name) => name.startsWith(`${PROVIDERS}.`))).toEqual([]);
  });

  test("C-21 a key that the file names for another address is not offered", async () => {
    const dir = dataDir();
    await setup(dir, CLOUD);
    const other = "https://api.example.test/v1";
    const byHand = { acme: { url: other, secretRef: refOf(URL1) } };
    fs.writeFileSync(join(dir, PROVIDERS), JSON.stringify(byHand));
    const said = await setup(dir, cloud({ 2: other, 12: "" }));
    expect([said.code, said.calls.length]).toEqual([1, 0]);
    expect(said.asked.at(-1)?.question).not.toContain("keep");
  });

  test.each([
    ["the small one", { 4: "0", 5: "0" }, "small-x", 1],
    ["the large one", { 7: "0", 8: "0" }, "large-x", 0],
  ] as const)(
    "C-03 without budgets, a model that costs nothing (%s) is named as unlimited",
    async (_, change, name, calls) => {
      const said = await setup(dataDir(), cloud({ ...change, 9: "", 10: "" }));
      expect([said.code, said.calls.length]).toEqual([0, calls]);
      expect(said.out).toContain(`${name} has no price`);
      expect(said.out).toContain("Calls to a model with a price are off");
    },
  );

  test.each(["local", "cloud"])(
    "C-04 %s: no tier or job may see more than in the shipped routing",
    async (kind) => {
      const dir = dataDir();
      const local = ["local", "qwen-example", String((await model()).port)];
      await setup(dir, kind === "local" ? local : CLOUD);
      const { tiers, jobs } = routingOf(dir);
      for (const tier of ["local", "small", "large"] as const) {
        expect(tiers[tier].maxDataClass).toBe(shipped.tiers[tier].maxDataClass as "shareable");
      }
      const limits = shipped.jobs as Record<string, { maxDataClass?: string }>;
      for (const [name, job] of Object.entries(jobs)) {
        expect([name, job.maxDataClass as string | undefined]).toEqual([
          name,
          limits[name]?.maxDataClass,
        ]);
      }
    },
  );

  test("a wrong answer from a pipe ends it: the lines after it would be taken for other questions", async () => {
    const dir = dataDir();
    const said = await setup(dir, cloud({ 4: "cheap" }), { isPiped: true });
    expect([said.code, said.asked.length]).toEqual([1, 5]);
    expect(files(dir)).toEqual([undefined, undefined]);
  });

  test("a stop at a question ends it, also at the one that replaces a file", async () => {
    const dir = dataDir();
    await setup(dir, CLOUD);
    const before = files(dir);
    for (const at of ["short name", "Replace the setup"]) {
      const stop = new AbortController();
      const onAsk = (question: string) => void (question.includes(at) && stop.abort());
      const said = await setup(dir, cloud({ 3: "other-x" }), { stop: stop.signal, onAsk });
      expect([said.code, said.asked.at(-1)?.question]).toEqual([1, expect.stringContaining(at)]);
      expect(files(dir)).toEqual(before);
    }
  });

  test("an answer without an end is given up", async () => {
    const body = () =>
      new ReadableStream({ pull: (to) => to.enqueue(new Uint8Array(100_000).fill(32)) });
    const said = await setup(dataDir(), CLOUD, { answer: () => new Response(body()) });
    expect(said.code).toBe(1);
    expect(said.err).toContain("not like a model");
  });

  test("keeps a provider that the user wrote by hand", async () => {
    const dir = dataDir();
    const other = { url: "https://api.example.test/v1", secretRef: "provider/other" };
    fs.writeFileSync(join(dir, PROVIDERS), JSON.stringify({ other }));
    const said = await setup(dir, CLOUD);
    expect([said.code, said.asked.length]).toEqual([0, CLOUD.length]);
    expect(providersOf(dir)).toEqual({ other, acme: { url: URL1, secretRef: NAME() } });
  });

  test("asks before it replaces files that are not valid", async () => {
    const dir = dataDir();
    const text = "{ nope";
    fs.writeFileSync(join(dir, PROVIDERS), text);
    const no = await setup(dir, [...CLOUD, "n"]);
    expect([no.code, ...files(dir), await stored(dir)]).toEqual([1, undefined, text, undefined]);
    expect(no.out).toContain("not valid");
    expect((await setup(dir, [...CLOUD, "y"])).code).toBe(0);
    expect(providersOf(dir)).toEqual({ acme: { url: URL1, secretRef: NAME() } });
  });

  test("C-21 the key is in no output, question, file, event or egress log", async () => {
    const dir = dataDir();
    const runs = [
      await setup(dir, CLOUD),
      await setup(dir, cloud({ 12: "" }), { answer: failure(401) }),
    ];
    expect(runs.map((r) => r.code)).toEqual([0, 1]);
    for (const said of runs) expect(said.all).not.toContain(KEY);
    for (const name of fs.readdirSync(dir)) {
      expect(fs.readFileSync(join(dir, name)).includes(KEY)).toBe(false);
    }
    const rows = await opened(dir, ({ store }) =>
      ["event", "egress_log"].map((table) => store.all(`SELECT * FROM ${table}`)),
    );
    expect(rows[1]).not.toEqual([]);
    expect(JSON.stringify(rows)).not.toContain(KEY);
  });

  test("C-21 an argument gets the usage and is not repeated", async () => {
    const said = await setup(dataDir(), [], { args: [KEY] });
    expect([said.code, said.asked.length]).toEqual([2, 0]);
    expect(said.err).toContain("hn setup");
    expect(said.all).not.toContain(KEY);
  });

  test("while a node is open on the directory it asks nothing", async () => {
    const dir = dataDir();
    const node = await openNode({ dataDir: dir, log, keys, launch: () => Promise.reject() });
    stops.push(() => node.close());
    const said = await setup(dir, CLOUD);
    expect([said.code, said.asked.length]).toEqual([1, 0]);
    expect(said.err).toContain("cli.node_in_use");
    expect(said.err).toMatch(/stop/i);
    expect(files(dir)).toEqual([undefined, undefined]);
    // It waits 5 seconds for the lock.
  }, 15_000);

  test("after a local setup, hostd has that routing in force", async () => {
    const llm = await model();
    const dir = dataDir();
    expect((await setup(dir, ["local", "qwen-example", String(llm.port)])).code).toBe(0);
    const node = await openNode({ dataDir: dir, log, keys, launch: () => Promise.reject() });
    stops.push(() => node.close());
    expect(node.routing?.status).toBe("active");
    expect(node.routing?.tiers.local.models.text).toBe("local:qwen-example");
  });

  test("C-21 cloud alone: the settings hold no port and no key, and no question is added", async () => {
    const dir = dataDir();
    await setup(dir, CLOUD);
    const said = await setup(dir, cloud({ 12: "" }));
    expect([said.code, said.asked.length]).toEqual([0, CLOUD.length]);
    expect(settingsOf(dir)).toEqual({ nodeKeyPlace: "file" });
    expect(read(dir, SETTINGS)).not.toContain(KEY);
  });

  test("the settings name the place where the node key is, not the one that was asked for", async () => {
    const dir = dataDir();
    const answers = ["local", "qwen-example", String((await model()).port)];
    await setup(dir, answers);
    fs.rmSync(join(dir, SETTINGS), { force: true });
    await setup(dir, [...answers, "y"], { place: "" });
    expect(settingsOf(dir)?.nodeKeyPlace).toBe("file");
  });

  test("the next setup offers the port in the settings", async () => {
    const llm = await model();
    const dir = dataDir();
    await setup(dir, ["local", "qwen-example", String(llm.port)]);
    const said = await setup(dir, ["local", "qwen-example", ""]);
    expect([said.code, said.asked.length, llm.requests.length]).toEqual([0, 3, 2]);
    expect(said.asked[2]?.question).toContain(`[${llm.port}]`);
  });

  test("an HN_LLAMA_PORT that differs from the port given is named, since it wins", async () => {
    const llm = await model();
    const answers = ["local", "qwen-example", String(llm.port)];
    const differs = await setup(dataDir(), answers, { port: 9 });
    expect(differs.out).toContain("HN_LLAMA_PORT");
    expect(differs.out).toMatch(LAST);
    const same = await setup(dataDir(), answers, { port: llm.port });
    expect([same.code, same.out.includes("HN_LLAMA_PORT")]).toEqual([0, false]);
  });

  test("a setup that is ended early writes no settings and changes none", async () => {
    const dir = dataDir();
    await setup(dir, ["local"]);
    expect(read(dir, SETTINGS)).toBeUndefined();
    await setup(dir, ["local", "qwen-example", String((await model()).port)]);
    const before = read(dir, SETTINGS);
    expect(before).toBeDefined();
    await setup(dir, ["local", "other-example"]);
    expect(read(dir, SETTINGS)).toBe(before);
  });
});
