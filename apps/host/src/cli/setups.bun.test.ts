// A change of the setup while hostd runs: over the local endpoint, with a scripted cloud provider and model servers of
// the test. The agentd is the real one, without a jail. Nothing leaves the machine.
import { afterEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLogger, redact } from "@hn/log";
import type { ModelRouting } from "@hn/spec-schema";
import { launchUnjailed, localRouting, type ModelScript, serveModel } from "@hn/testkit";
import { type Dial, Egress, EgressError, type Outbound } from "../egress/index";
import { connectLocal, type LocalConnection, type Notice } from "../transport/index";
import { Vault } from "../vault/index";
import { runCli } from "./index";
import type { SetupChange, SetupPreview } from "./models";
import { openLog, openNode } from "./node";
import type { SetupStep } from "./setup-files";
import { Setups } from "./setups";

const MAIN = join(import.meta.dir, "../../../agentd/src/main.ts");
const KEY = "sk-canary-zzqqzzqq1234"; // gitleaks:allow (made-up test value)
const NEW_KEY = "sk-canary-newnewnew5678"; // gitleaks:allow (made-up test value)
const SAID = "zzserversaidqqqq";
const A = "https://api.example.com/v1";
const B = "https://api.example.test/v1";
const ROUTING = "model-routing.json";
const PROVIDERS = "model-providers.json";
const SETTINGS = "settings.json";
const REST = "setup-change.json";
const log = createLogger({ sink: () => {}, now: () => 0 });
const keys = { newKey: "file" as const, credentials: [] };

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const clean of cleanups.splice(0).reverse()) await clean();
});
async function until<T>(get: () => T | undefined | false): Promise<T> {
  for (let i = 0; i < 1000; i++) {
    const got = get();
    if (got) return got;
    await new Promise((done) => setTimeout(done, 10));
  }
  throw new Error("condition never held");
}
function tempDir(): string {
  const dir = fs.mkdtempSync(join(tmpdir(), "hn-setups-"));
  cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
async function model(script?: ModelScript) {
  const server = await serveModel(script);
  cleanups.push(server.stop);
  return server;
}

const chat = (content = "ok") =>
  Response.json({
    choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
    usage: { prompt_tokens: 1000, completion_tokens: 1000 },
  });
const call = (tool: string, args: object) =>
  Response.json({
    choices: [
      {
        index: 0,
        message: {
          role: "assistant",
          content: null,
          tool_calls: [
            {
              id: "c1",
              type: "function",
              function: { name: tool, arguments: JSON.stringify(args) },
            },
          ],
        },
        finish_reason: "tool_calls",
      },
    ],
    usage: { prompt_tokens: 1000, completion_tokens: 1000 },
  });
type Cloud = NonNullable<SetupChange["cloud"]>;
const cloud = (over: Partial<Cloud> = {}): SetupChange => ({
  local: null,
  cloud: {
    provider: "acme",
    url: A,
    small: { name: "small-x", input_usd: 1, output_usd: 2 },
    large: { name: "large-x", input_usd: 3, output_usd: 4 },
    window_usd: 5,
    week_usd: 20,
    key: "set",
    ...over,
  },
});
const local = (port: number, name = "qwen-example"): SetupChange => ({
  local: { model: name, port },
  cloud: null,
});

interface Options {
  dataDir?: string;
  /** What the cloud provider answers. */
  answer?: (request: Outbound) => Response | Promise<Response>;
  port?: number;
}
/** `hn` without arguments, once it takes clients. */
async function hostd({ dataDir = tempDir(), answer = () => chat(), port }: Options = {}) {
  const said: string[] = [];
  const calls: Outbound[] = [];
  const stop = new AbortController();
  const dialRemote: Dial = async (request) => {
    calls.push(request);
    return answer(request);
  };
  const env = {
    HN_DATA_DIR: dataDir,
    HN_NODE_KEY_PLACE: "file",
    ...(port !== undefined && { HN_LLAMA_PORT: String(port) }),
  };
  const io = {
    env,
    out: (line: string) => void said.push(line),
    err: (line: string) => void said.push(line),
    stop: stop.signal,
    launch: () => launchUnjailed(MAIN),
    dialRemote,
  };
  const over = runCli([], io);
  const end = () => {
    stop.abort();
    return over;
  };
  cleanups.push(end);
  await until(() => said.some((line) => line.includes("local.listening")));
  const events: Notice[] = [];
  const me = await connectLocal({ dataDir, onEvent: (e) => void events.push(e) });
  cleanups.push(() => me.close());
  const endOf = (runId: string) =>
    until(() =>
      events
        .flatMap((e) =>
          e.method === "run.ended" && e.params.run_id === runId ? [e.params.end] : [],
        )
        .at(0),
    );
  const ask = async (text: string) => {
    const result = await me.request("ask", { text, typed: true });
    if (result.status !== "started") throw new Error(JSON.stringify(result));
    return result.run_id;
  };
  return { dataDir, said, calls, me, end, ask, endOf, events };
}

async function preview(me: LocalConnection, change: SetupChange): Promise<SetupPreview> {
  const plan = await me.request("setup.preview", { change });
  if (plan.status !== "setup_change") throw new Error(JSON.stringify(plan));
  return plan;
}
async function apply(me: LocalConnection, change: SetupChange, key?: string) {
  const { change_hash } = await preview(me, change);
  return me.request("setup.apply", { change, change_hash, ...(key !== undefined && { key }) });
}
const DONE = { status: "setup_applied" as const, unchecked: [] };
const setupOf = async (me: LocalConnection) => {
  const now = await me.request("setup.read", {});
  if (now.status !== "setup") throw new Error(JSON.stringify(now));
  return now;
};

const read = (dir: string, name: string) =>
  fs.existsSync(join(dir, name)) ? fs.readFileSync(join(dir, name), "utf8") : undefined;
const json = (dir: string, name: string) => JSON.parse(read(dir, name) ?? "null");
const filesOf = (dir: string) =>
  [SETTINGS, PROVIDERS, ROUTING, REST].map((name) => read(dir, name));
const authOf = (call: Outbound | undefined) => call?.headers.authorization;
const modelOf = (call: Outbound | undefined) =>
  JSON.parse(new TextDecoder().decode(call?.body ?? new Uint8Array())).model;
/** Every key in the vault of a stopped node, by its name. */
async function vaultOf(dataDir: string): Promise<Record<string, string | undefined>> {
  const base = await openLog({ dataDir, log, keys });
  try {
    const vault = await Vault.open(base.store, base.keys);
    const refs = base.store.all("SELECT ref FROM vault").map(({ ref }) => String(ref));
    return Object.fromEntries(refs.map((ref) => [ref, vault.get(ref)?.reveal()]));
  } finally {
    base.close();
  }
}

describe("a change while hostd runs", () => {
  test("a local model, then a provider: in force at once, and read back without the key", async () => {
    const llm = await model({ answer: "from local", memory: [] });
    const node = await hostd({ answer: () => chat("from the cloud") });
    expect(await setupOf(node.me)).toEqual({
      status: "setup",
      setup: { kind: "none" },
      key_stored: false,
      changed_at: null,
    });
    expect(await node.me.request("ask", { text: "hi", typed: true })).toMatchObject({
      code: "no_routing",
    });

    const first = local(llm.port);
    expect(await preview(node.me, first)).toMatchObject({
      before: { kind: "none" },
      after: { kind: "set", ...first },
      main_agent: { before: null, after: "local" },
      checks: [{ server: "local", call: "free" }],
      deletes_key: false,
    });
    expect(filesOf(node.dataDir)).toEqual([undefined, undefined, undefined, undefined]);
    expect(await apply(node.me, first)).toEqual(DONE);
    expect(await node.endOf(await node.ask("hi"))).toEqual({
      outcome: "completed",
      text: "from local",
    });

    const both = { ...cloud(), local: first.local };
    expect(await preview(node.me, both)).toMatchObject({
      main_agent: { before: "local", after: "small" },
      // The local server is known by now.
      checks: [{ server: "cloud", call: "paid" }],
    });
    expect(await apply(node.me, both, KEY)).toEqual(DONE);
    expect(await node.endOf(await node.ask("hi"))).toMatchObject({ text: "from the cloud" });
    const now = await setupOf(node.me);
    const { key: _, ...shown } = both.cloud as Cloud;
    expect(now).toMatchObject({
      setup: { kind: "set", local: first.local, cloud: shown },
      key_stored: true,
    });
    expect(Math.abs(Date.now() - Date.parse(String(now.changed_at)))).toBeLessThan(60_000);
    expect(await node.me.request("status", {})).toMatchObject({ setup_changed_at: now.changed_at });
    expect(JSON.stringify(now)).not.toContain(KEY);
  }, 60_000);

  test("C-21 the key is in no answer, file, log or event, and neither is the address in a log", async () => {
    const node = await hostd();
    const plan = await preview(node.me, cloud());
    const done = await apply(node.me, cloud(), KEY);
    const later = await setupOf(node.me);
    expect(JSON.stringify([plan, done, later, node.events])).not.toContain(KEY);
    await node.end();
    for (const word of [KEY, A, "acme", "small-x"])
      expect(node.said.join("\n")).not.toContain(word);
    for (const { name } of fs
      .readdirSync(node.dataDir, { withFileTypes: true })
      .filter((it) => it.isFile())) {
      expect([name, fs.readFileSync(join(node.dataDir, name)).includes(KEY)]).toEqual([
        name,
        false,
      ]);
    }
    expect(Object.values(await vaultOf(node.dataDir))).toEqual([KEY]);
  }, 30_000);

  test("C-21 a new address never gets the key of the old one, and the old key is deleted", async () => {
    const node = await hostd();
    await apply(node.me, cloud(), KEY);
    const moved = cloud({ url: B });
    for (const key of ["keep", "replace"] as const) {
      expect(
        await node.me.request("setup.preview", { change: cloud({ url: B, key }) }),
      ).toMatchObject({ code: "key_mismatch", detail: "setup.no_key" });
    }
    expect(await preview(node.me, moved)).toMatchObject({ deletes_key: true });
    expect(await apply(node.me, moved, NEW_KEY)).toEqual(DONE);
    expect(node.calls.map((call) => [call.url.origin, authOf(call)])).toEqual([
      [new URL(A).origin, `Bearer ${KEY}`],
      [new URL(B).origin, `Bearer ${NEW_KEY}`],
    ]);
    await node.end();
    expect(Object.values(await vaultOf(node.dataDir))).toEqual([NEW_KEY]);
  }, 30_000);

  test("C-21 an address changed in the file by hand gets no key", async () => {
    const node = await hostd();
    await apply(node.me, cloud(), KEY);
    await node.end();
    const { acme } = json(node.dataDir, PROVIDERS);
    fs.writeFileSync(join(node.dataDir, PROVIDERS), JSON.stringify({ acme: { ...acme, url: B } }));
    const again = await hostd({ dataDir: node.dataDir });
    expect(await setupOf(again.me)).toMatchObject({ key_stored: false });
    expect(await again.endOf(await again.ask("hi"))).toMatchObject({ outcome: "failed" });
    expect(again.calls).toEqual([]);
  }, 60_000);

  test("a replaced key is checked before it is stored", async () => {
    let status = 200;
    const node = await hostd({
      answer: () => (status === 200 ? chat() : Response.json({ e: SAID }, { status })),
    });
    await apply(node.me, cloud(), KEY);
    const before = filesOf(node.dataDir);
    const change = cloud({ key: "replace" });
    expect(await preview(node.me, change)).toMatchObject({
      deletes_key: false,
      checks: [{ server: "cloud", call: "paid" }],
    });
    status = 401;
    expect(await apply(node.me, change, NEW_KEY)).toEqual({
      status: "refused",
      code: "check_failed",
      detail: "setup.cloud_unauthorized",
    });
    expect(filesOf(node.dataDir)).toEqual(before);
    status = 200;
    expect(await apply(node.me, change, NEW_KEY)).toEqual(DONE);
    expect(node.calls.map(authOf)).toEqual([KEY, NEW_KEY, NEW_KEY].map((key) => `Bearer ${key}`));
    await node.end();
    expect(Object.values(await vaultOf(node.dataDir))).toEqual([NEW_KEY]);
  }, 30_000);

  const failure = (status: number) => () => Response.json({ error: SAID }, { status });
  test.each<[string, () => Response]>([
    ["refused", failure(400)],
    ["unauthorized", failure(401)],
    ["unpaid", failure(402)],
    ["forbidden", failure(403)],
    ["not_found", failure(404)],
    ["limited", failure(429)],
    ["failed", failure(500)],
    ["no_model", () => Response.json({ hello: SAID })],
    [
      "unreachable",
      () => {
        throw new EgressError("egress.unreachable", SAID);
      },
    ],
  ])(
    "C-26 a failed check says %s and nothing of the server's, and changes nothing",
    async (reason, answer) => {
      const node = await hostd({ answer });
      const result = await apply(node.me, cloud(), KEY);
      expect(result).toEqual({
        status: "refused",
        code: "check_failed",
        detail: `setup.cloud_${reason}`,
      });
      expect(filesOf(node.dataDir)).toEqual([undefined, undefined, undefined, undefined]);
      expect(await setupOf(node.me)).toMatchObject({ setup: { kind: "none" } });
      await node.end();
      expect(node.said.join("\n")).not.toContain(SAID);
      expect(await vaultOf(node.dataDir)).toEqual({});
    },
    30_000,
  );

  test("what is agreed to has to hold: another hash, other files, a key too many or none", async () => {
    const node = await hostd();
    const change = cloud();
    const { change_hash } = await preview(node.me, change);
    const give = (over: object) =>
      node.me.request("setup.apply", { change, change_hash, key: KEY, ...over });
    expect(await give({ change: cloud({ week_usd: 21 }) })).toMatchObject({ code: "changed" });
    expect(await give({ key: undefined })).toMatchObject({ detail: "setup.key_missing" });
    fs.writeFileSync(join(node.dataDir, ROUTING), JSON.stringify(localRouting()));
    expect(await give({})).toMatchObject({ code: "changed" });
    expect(node.calls).toEqual([]);
    expect(await apply(node.me, change, KEY)).toEqual(DONE);
    const keep = cloud({ key: "keep" });
    expect(await apply(node.me, keep, KEY)).toMatchObject({ detail: "setup.key_unexpected" });
    expect(await node.me.request("setup.preview", { change })).toMatchObject({
      detail: "setup.key_exists",
    });
  }, 30_000);

  test("C-21 files that change during the check stop the change, and the new key is not stored", async () => {
    const dataDir = tempDir();
    const text = JSON.stringify(localRouting());
    const node = await hostd({
      dataDir,
      answer: () => {
        fs.writeFileSync(join(dataDir, ROUTING), text);
        return chat();
      },
    });
    expect(await apply(node.me, cloud(), KEY)).toMatchObject({ code: "changed" });
    await node.end();
    expect(filesOf(dataDir)).toEqual([undefined, undefined, text, undefined]);
    expect(await vaultOf(dataDir)).toEqual({});
  }, 30_000);

  test.each<[string, SetupChange]>([
    ["neither part", { local: null, cloud: null }],
    ["an IP address", cloud({ url: "https://192.0.2.1/v1" })],
    ["an address that is not as written", cloud({ url: "https://API.example.com/v1" })],
    ["a name that stands for nothing", cloud({ provider: "none" })],
    ["a placeholder", local(8080, "TODO")],
  ])("C-03 refuses %s", async (_, change) => {
    const { me } = await hostd();
    expect(await me.request("setup.preview", { change })).toMatchObject({ code: "invalid_setup" });
  });

  test("one change at a time, and hostd that stops breaks a check off", async () => {
    const held = Promise.withResolvers<Response>();
    const node = await hostd({ answer: () => held.promise });
    const first = apply(node.me, cloud(), KEY).catch(() => "closed");
    await until(() => node.calls.length === 1);
    expect(await apply(node.me, cloud(), KEY)).toMatchObject({ code: "busy" });
    const over = node.end();
    held.resolve(chat());
    await over;
    await first;
    expect(filesOf(node.dataDir)).toEqual([undefined, undefined, undefined, undefined]);
    expect(await vaultOf(node.dataDir)).toEqual({});
  }, 30_000);

  test("C-03 budgets: what is spent stays spent, and without one no paid call is made", async () => {
    // The check costs 0.3 USD.
    const small = { name: "small-x", input_usd: 100, output_usd: 200 };
    const node = await hostd();
    await apply(node.me, cloud({ small, window_usd: 0.2, week_usd: 0.2 }), KEY);
    const spent = async () => {
      const host = await node.me.request("status", {});
      return host.status === "host" ? host.budget?.window : undefined;
    };
    expect(await spent()).toMatchObject({ limit_usd: 0.2, spent_usd: 0.3 });
    const other = { ...small, name: "other-x" };
    const tight = cloud({ small: other, window_usd: 0.25, week_usd: 1, key: "keep" });
    expect((await preview(node.me, tight)).checks).toEqual([
      { server: "cloud", call: "no_budget" },
    ]);
    expect(await apply(node.me, tight)).toEqual({ status: "setup_applied", unchecked: ["cloud"] });
    expect(node.calls).toHaveLength(1);
    // Higher budgets alone need no check.
    const raised = cloud({ small: other, window_usd: 1, week_usd: 1, key: "keep" });
    expect((await preview(node.me, raised)).checks).toEqual([]);
    expect(await apply(node.me, raised)).toEqual(DONE);
    expect(await spent()).toMatchObject({ limit_usd: 1, spent_usd: 0.3 });
  }, 30_000);

  test("a changed large model alone is the one that is checked", async () => {
    const node = await hostd();
    await apply(node.me, cloud(), KEY);
    const large = { name: "larger-x", input_usd: 0, output_usd: 0 };
    const change = cloud({ large, key: "keep" });
    expect(await preview(node.me, change)).toMatchObject({
      free_models: ["larger-x"],
      checks: [{ server: "cloud", call: "free" }],
    });
    await apply(node.me, change);
    expect(node.calls.map(modelOf)).toEqual(["small-x", "larger-x"]);
  }, 30_000);

  test("the port that a variable sets wins, and the answer says so", async () => {
    const llm = await model();
    const node = await hostd({ port: llm.port });
    const plan = await preview(node.me, local(9));
    expect(plan.after).toMatchObject({ local: { port: llm.port } });
    expect(await apply(node.me, local(9))).toEqual(DONE);
    expect(llm.requests).toHaveLength(1);
  }, 30_000);
});

describe("a run that is under way", () => {
  /** A provider that holds the answer to a question until `release`. */
  async function asking() {
    const held = Promise.withResolvers<void>();
    const node = await hostd({
      answer: async ({ url, body }) => {
        const isCheck = new TextDecoder().decode(body).includes("Say OK.");
        if (!isCheck && url.href.startsWith(A)) await held.promise;
        return chat(`from ${url.hostname}`);
      },
    });
    await apply(node.me, cloud(), KEY);
    const run = await node.ask("hold this");
    await until(() => node.calls.length === 2);
    return { ...node, run, release: () => held.resolve() };
  }

  test("C-21 ends with the provider and the key that it began with; then the old key is deleted", async () => {
    const node = await asking();
    expect(await apply(node.me, cloud({ url: B }), NEW_KEY)).toEqual(DONE);
    // Both are there, and a crash now would still delete the old one.
    const { drop } = json(node.dataDir, REST);
    expect(drop).toHaveLength(1);
    expect(json(node.dataDir, PROVIDERS).acme.secretRef).not.toBe(drop[0]);
    node.release();
    expect(await node.endOf(node.run)).toEqual({
      outcome: "completed",
      text: `from ${new URL(A).hostname}`,
    });
    expect(await node.endOf(await node.ask("again"))).toMatchObject({
      text: `from ${new URL(B).hostname}`,
    });
    expect(authOf(node.calls.at(-1))).toBe(`Bearer ${NEW_KEY}`);
    expect(read(node.dataDir, REST)).toBeUndefined();
    await node.end();
    expect(Object.values(await vaultOf(node.dataDir))).toEqual([NEW_KEY]);
  }, 60_000);

  test("C-03 stops at a budget that is lowered", async () => {
    const held = Promise.withResolvers<void>();
    const node = await hostd({
      answer: async ({ body }) => {
        if (new TextDecoder().decode(body).includes("Say OK.")) return chat();
        await held.promise;
        return call("memory", { action: "read" });
      },
    });
    await apply(node.me, cloud(), KEY);
    const run = await node.ask("hold this");
    await until(() => node.calls.length === 2);
    expect(await apply(node.me, cloud({ window_usd: 0, key: "keep" }))).toEqual(DONE);
    held.resolve();
    expect(await node.endOf(run)).toMatchObject({ outcome: "failed" });
    expect(node.calls).toHaveLength(2);
  }, 60_000);

  test("C-21 one that waits for the user goes on with the new setup, and no old key is kept for it", async () => {
    const node = await hostd({
      answer: ({ url, body }) => {
        const text = new TextDecoder().decode(body);
        const isAsked = text.includes("Say OK.") || text.includes('"role":"tool"');
        return isAsked
          ? chat(`from ${url.hostname}`)
          : call("ask_user", { question: "Which one?" });
      },
    });
    await apply(node.me, cloud(), KEY);
    const run = await node.ask("ask me");
    const question = await until(() =>
      node.events.flatMap((e) => (e.method === "run.asked" ? e.params.questions : [])).at(0),
    );
    await apply(node.me, cloud({ url: B }), NEW_KEY);
    // At the latest when its agentd has ended.
    await until(() => read(node.dataDir, REST) === undefined);
    const answer = { kind: "text", text: "this one", typed: true } as const;
    await node.me.request("question.answer", { question_id: question, answer });
    expect(await node.endOf(run)).toMatchObject({ text: `from ${new URL(B).hostname}` });
    expect(node.calls.filter((it) => authOf(it) === `Bearer ${KEY}`)).toHaveLength(2);
  }, 60_000);

  test("C-21 a second change before the run has ended keeps the first key to be deleted", async () => {
    const node = await asking();
    await apply(node.me, cloud({ url: B }), NEW_KEY);
    const llm = await model();
    await apply(node.me, local(llm.port));
    expect(json(node.dataDir, REST).drop).toHaveLength(2);
    node.release();
    await node.endOf(node.run);
    await node.end();
    expect(await vaultOf(node.dataDir)).toEqual({});
    expect(json(node.dataDir, PROVIDERS)).toEqual({});
  }, 60_000);
});

describe("a change that is broken off", () => {
  const STEPS: SetupStep[] = ["announced", "key", "decided", "settings", "providers", "routing"];

  /** A stopped node with a setup, and what changes it, in this process. */
  async function direct(onStep: (step: SetupStep, dataDir: string) => void) {
    const { dataDir, me, end } = await hostd();
    await apply(me, cloud(), KEY);
    await end();
    const old = filesOf(dataDir);
    const base = await openLog({ dataDir, log, keys });
    const vault = await Vault.open(base.store, base.keys);
    const faults: unknown[] = [];
    const setups = new Setups({
      dataDir,
      vault,
      settings: () => ({}),
      nodeKeyPlace: "file",
      onFault: (error) => void faults.push(error),
      gateway: (models) =>
        new Egress(
          {
            store: base.store,
            routingFile: "",
            providers: new Map(),
            mcpServers: new Map(),
            secret: (ref) => vault.get(ref),
            now: Date.now,
            dialRemote: async () => chat(),
          },
          models,
        ),
      onStep: (step) => onStep(step, dataDir),
    });
    const change = () => {
      const plan = setups.preview(NEXT);
      if (plan.status !== "setup_change") throw new Error("no plan");
      return setups.apply(NEXT, plan.change_hash, redact(NEW_KEY));
    };
    return { dataDir, old, setups, change, faults, close: base.close };
  }
  const NEXT = cloud({ url: B, window_usd: 7 });

  /** The data directory as it was after each step of one change: what a power cut would have left. */
  async function cuts() {
    const copies = new Map<SetupStep, string>();
    const node = await direct((step, dataDir) => {
      const copy = tempDir();
      // Windows lets nobody copy a -shm file in use. SQLite makes it anew from the log, as after a power cut.
      const filter = (from: string) => !from.endsWith("-shm");
      fs.cpSync(dataDir, copy, { recursive: true, filter });
      copies.set(step, copy);
    });
    expect(await node.change()).toEqual(DONE);
    node.close();
    expect(node.faults).toEqual([]);
    return { copies, old: node.old, next: filesOf(node.dataDir) };
  }

  test.each<SetupStep>(["announced", "key"])(
    "C-21 an error after the step %s leaves the old setup, and no new key",
    async (at) => {
      const node = await direct((step) => {
        if (step === at) throw new Error("scripted");
      });
      const before = node.setups.read();
      await expect(node.change()).rejects.toThrow("scripted");
      expect(node.setups.read()).toEqual(before);
      node.close();
      expect(filesOf(node.dataDir)).toEqual(node.old);
      expect(Object.values(await vaultOf(node.dataDir))).toEqual([KEY]);
    },
    30_000,
  );

  test("C-21 a decided change counts when its files cannot be written yet, and shows a new time", async () => {
    let isBroken = true;
    const node = await direct((step) => {
      if (isBroken && step === "settings") throw new Error("scripted");
    });
    const start = Date.now();
    expect(await node.change()).toEqual(DONE);
    expect(node.faults).toHaveLength(1);
    expect(node.setups.read()).toMatchObject({ setup: { cloud: { url: B } }, key_stored: true });
    expect(node.setups.changedAt).toBeGreaterThanOrEqual(start);
    // The old key stays until the files no longer name it.
    expect(json(node.dataDir, PROVIDERS).acme.url).toBe(A);
    expect(() => node.setups.preview(NEXT)).toThrow(REST);
    isBroken = false;
    expect(node.setups.preview(NEXT)).toMatchObject({ detail: "setup.key_exists" });
    node.setups.release();
    node.close();
    expect(json(node.dataDir, PROVIDERS).acme.url).toBe(B);
    expect(Object.values(await vaultOf(node.dataDir))).toEqual([NEW_KEY]);
  }, 30_000);

  test("C-21 a power cut at each step leaves the old setup or the new one, with its key alone", async () => {
    const { copies, old, next } = await cuts();
    expect([...copies.keys()]).toEqual(STEPS);
    for (const [step, dataDir] of copies) {
      const isNew = STEPS.indexOf(step) >= STEPS.indexOf("decided");
      const node = await openNode({
        dataDir,
        log,
        keys,
        launch: () => Promise.reject(new Error("no agent")),
      });
      const now = node.setups.read();
      await node.close();
      expect([step, now.key_stored, now.setup]).toMatchObject([
        step,
        true,
        { kind: "set", cloud: isNew ? { url: B, window_usd: 7 } : { url: A, window_usd: 5 } },
      ]);
      const cleaned = (files: typeof old) =>
        files.map((text) => text?.replace(/-[0-9a-f]{8}"/, '"'));
      expect([step, ...cleaned(filesOf(dataDir))]).toEqual([step, ...cleaned(isNew ? next : old)]);
      expect([step, ...Object.values(await vaultOf(dataDir))]).toEqual([
        step,
        isNew ? NEW_KEY : KEY,
      ]);
    }
  }, 60_000);

  test("hostd does not start on a change that it cannot finish or read", async () => {
    const dataDir = tempDir();
    for (const rest of [
      "{ nope",
      '{"drop":["notion/oauth"]}',
      '{"drop":[["provider/x"]]}',
      '{"drop":[],"files":{}}',
    ]) {
      fs.writeFileSync(join(dataDir, REST), rest);
      const err: string[] = [];
      const stop = new AbortController().signal;
      const env = { HN_DATA_DIR: dataDir, HN_NODE_KEY_PLACE: "file" };
      const code = await runCli([], {
        env,
        stop,
        out: () => {},
        err: (line) => void err.push(line),
      });
      expect([code, err.at(-1)]).toEqual([78, expect.stringContaining(REST)]);
    }
  }, 30_000);
});

describe("what the user wrote by hand", () => {
  /** The files of a cloud setup, changed. */
  async function byHand(edit: (routing: ModelRouting, providers: Record<string, object>) => void) {
    const node = await hostd();
    await apply(node.me, cloud(), KEY);
    await node.end();
    const [routing, providers] = [json(node.dataDir, ROUTING), json(node.dataDir, PROVIDERS)];
    edit(routing, providers);
    fs.writeFileSync(join(node.dataDir, ROUTING), JSON.stringify(routing));
    fs.writeFileSync(join(node.dataDir, PROVIDERS), JSON.stringify(providers));
    return hostd({ dataDir: node.dataDir });
  }

  test("C-04 a stricter class and a job of the user stay; the other jobs follow the tiers", async () => {
    const mine = {
      tier: "large" as const,
      maxDataClass: "shareable" as const,
      fallback: ["queue" as const],
      source: "plan" as const,
    };
    const node = await byHand((routing) => {
      routing.tiers.large.maxDataClass = "shareable";
      for (const job of Object.values(routing.jobs)) {
        if (job.tier !== "inherit" && job.tier !== "local") job.maxDataClass = "shareable";
      }
      routing.jobs.pack_architect = mine;
    });
    expect((await setupOf(node.me)).setup).toMatchObject({ kind: "set" });
    const llm = await model();
    expect(await apply(node.me, local(llm.port))).toEqual(DONE);
    const back = cloud();
    await apply(node.me, back, KEY);
    const { tiers, jobs } = json(node.dataDir, ROUTING) as ModelRouting;
    expect([tiers.small.maxDataClass, tiers.large.maxDataClass]).toEqual([
      "pseudonymizable",
      "shareable",
    ]);
    expect(jobs.pack_architect).toEqual(mine);
    expect(jobs.main_agent).toMatchObject({ tier: "small", maxDataClass: "shareable" });
  }, 60_000);

  test("C-04 jobs that the user keeps on this machine stay there when only a budget changes", async () => {
    const llm = await model();
    const node = await hostd();
    const both = { ...cloud(), local: local(llm.port).local };
    await apply(node.me, both, KEY);
    await node.end();
    const routing = json(node.dataDir, ROUTING) as ModelRouting;
    const { main_agent, subagent_default } = routing.jobs;
    // Just what `hn setup` makes of them when there is no provider.
    for (const job of [main_agent, subagent_default]) {
      if (!job) throw new Error("no such job");
      Object.assign(job, { tier: "local", fallback: ["queue"] });
      delete job.offlineTier;
    }
    fs.writeFileSync(join(node.dataDir, ROUTING), JSON.stringify(routing));
    const again = await hostd({ dataDir: node.dataDir });
    const raised = { local: both.local, cloud: { ...cloud({ key: "keep" }).cloud, week_usd: 30 } };
    const change = raised as SetupChange;
    expect((await preview(again.me, change)).main_agent).toEqual({
      before: "local",
      after: "local",
    });
    expect(await apply(again.me, change)).toEqual(DONE);
    const { jobs } = json(node.dataDir, ROUTING) as ModelRouting;
    expect([jobs.main_agent, jobs.subagent_default] as unknown[]).toEqual([
      main_agent,
      subagent_default,
    ]);
    expect(jobs.pack_architect?.tier).toBe("large");
  }, 60_000);

  test("C-04 a stricter class survives a file that is damaged or deleted while hostd runs", async () => {
    for (const text of ["{ nope", undefined]) {
      const node = await byHand((routing) => {
        routing.tiers.large.maxDataClass = "shareable";
        for (const job of Object.values(routing.jobs)) {
          if (job.tier !== "inherit" && job.tier !== "local") job.maxDataClass = "shareable";
        }
      });
      const file = join(node.dataDir, ROUTING);
      if (text === undefined) fs.rmSync(file);
      else fs.writeFileSync(file, text);
      expect(await apply(node.me, cloud({ week_usd: 30, key: "keep" }))).toEqual(DONE);
      expect(json(node.dataDir, ROUTING).tiers.large.maxDataClass).toBe("shareable");
    }
  }, 60_000);

  test("C-21 files changed since the start are what a change replaces; the key in use is deleted too", async () => {
    const node = await hostd();
    await apply(node.me, cloud(), KEY);
    fs.writeFileSync(join(node.dataDir, PROVIDERS), "{}");
    expect((await setupOf(node.me)).setup.kind).toBe("set");
    const llm = await model();
    expect(await preview(node.me, local(llm.port))).toMatchObject({
      before: { kind: "by_hand", tiers: [] },
      deletes_key: true,
    });
    await apply(node.me, local(llm.port));
    await node.end();
    expect(await vaultOf(node.dataDir)).toEqual({});
  }, 30_000);

  test("C-21 a key under a name of the user's own does not go to an address changed in the file", async () => {
    const node = await hostd();
    await node.end();
    const base = await openLog({ dataDir: node.dataDir, log, keys });
    (await Vault.open(base.store, base.keys)).set("provider/mine", redact(KEY));
    base.close();
    const write = (url: string) =>
      fs.writeFileSync(
        join(node.dataDir, PROVIDERS),
        JSON.stringify({ acme: { url, secretRef: "provider/mine" } }),
      );
    write(A);
    const again = await hostd({ dataDir: node.dataDir });
    write(B);
    const change = cloud({ url: B, key: "keep" });
    expect(await again.me.request("setup.preview", { change })).toMatchObject({
      detail: "setup.no_key",
    });
    write(A);
    expect(await apply(again.me, cloud({ key: "keep" }))).toEqual(DONE);
  }, 30_000);

  test("tiers of two providers are by hand; an unused one makes no difference and stays", async () => {
    const other = { url: B, secretRef: "provider/other" };
    const unused = await byHand((_, providers) => {
      providers.other = other;
    });
    expect((await setupOf(unused.me)).setup.kind).toBe("set");
    await apply(unused.me, cloud({ week_usd: 30, key: "keep" }));
    expect(json(unused.dataDir, PROVIDERS).other).toEqual(other);

    const two = await byHand((routing, providers) => {
      providers.other = other;
      routing.tiers.large.provider = "other";
    });
    expect(await setupOf(two.me)).toMatchObject({
      setup: { kind: "by_hand", window_usd: 5, week_usd: 20 },
      key_stored: false,
    });
  }, 60_000);

  test("files that are not valid are unreadable, and a change replaces them", async () => {
    const dataDir = tempDir();
    fs.writeFileSync(join(dataDir, ROUTING), "{ nope");
    const node = await hostd({ dataDir });
    expect((await setupOf(node.me)).setup).toEqual({ kind: "unreadable" });
    expect(await preview(node.me, cloud())).toMatchObject({
      before: { kind: "unreadable" },
      main_agent: { before: null, after: "small" },
      deletes_key: false,
    });
    expect(await apply(node.me, cloud(), KEY)).toEqual(DONE);
  }, 30_000);
});

describe("hn setup with a running hostd", () => {
  test("C-21 has hostd make the change, and hostd goes on", async () => {
    const node = await hostd();
    const lines = ["cloud", "acme", A, "small-x", "1", "2", "", "5", "20", "", KEY];
    const out: string[] = [];
    const run = (answers: string[]) => {
      const left = [...answers];
      const prompt = { isTerminal: true, ask: async () => left.shift(), close() {} };
      const say = (line: string) => void out.push(line);
      const env = { HN_DATA_DIR: node.dataDir, HN_NODE_KEY_PLACE: "file" };
      return runCli(["setup"], {
        env,
        prompt,
        out: say,
        err: say,
        stop: new AbortController().signal,
      });
    };
    expect(await run(lines)).toBe(0);
    expect(out.at(-1)).toBe("hostd uses it from now on.");
    expect(await setupOf(node.me)).toMatchObject({ key_stored: true });
    // An empty key keeps the stored one.
    lines[8] = "30";
    lines[10] = "";
    expect(await run([...lines, "y"])).toBe(0);
    expect((await setupOf(node.me)).setup).toMatchObject({ cloud: { week_usd: 30 } });
    // The file is gone, so hostd has no key to keep or replace: the typed one is a new one.
    fs.rmSync(join(node.dataDir, PROVIDERS));
    lines[10] = NEW_KEY;
    out.length = 0;
    expect(await run([...lines, "y"])).toBe(0);
    expect(out.join("\n")).toContain("The files were changed since hostd started.");
    expect(out.join("\n")).not.toMatch(/sk-canary/);
    await node.end();
    expect(Object.values(await vaultOf(node.dataDir))).toEqual([NEW_KEY]);
  }, 30_000);
});
