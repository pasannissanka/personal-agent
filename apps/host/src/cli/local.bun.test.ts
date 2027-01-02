// A running hostd and its local clients, `hn` among them, end to end but without a jail: the real agentd source and a scripted model.
import { afterEach, expect, test } from "bun:test";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLogger } from "@hn/log";
import type { LogEvent } from "@hn/spec-schema";
import {
  createRng,
  FakeClock,
  launchUnjailed,
  localRouting,
  type ModelScript,
  readFixtureJson,
  serveModel,
  ulid,
} from "@hn/testkit";
import { LaunchError } from "../launcher/index";
import { coreChecks } from "../registry/core-pack";
import { contentHash, Registry } from "../registry/index";
import {
  connectLocal,
  type LocalCall,
  type LocalPeer,
  listenLocal,
  type Notice,
} from "../transport/index";
import { type Io, runCli } from "./index";
import { HOST_VERSION } from "./local";
import { type HostNode, marksOf, openLog, openNode } from "./node";

const MAIN = join(import.meta.dir, "../../../agentd/src/main.ts");
const CANARY = "zzcanaryqqqqqqqq";
const WITHHELD =
  "A part of this conversation was left out: this model may not see it. The agent does not know that.";
const WIN = process.platform === "win32";
const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const clean of cleanups.splice(0).reverse()) await clean();
});
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
async function until<T>(get: () => T | undefined | false): Promise<T> {
  for (let i = 0; i < 1000; i++) {
    const got = get();
    if (got) return got;
    await sleep(10);
  }
  throw new Error("condition never held");
}

function tempDir(): string {
  const dir = fs.mkdtempSync(join(tmpdir(), "hn-serve-"));
  cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** `hn <args>` as a client of the hostd of `dataDir`. */
function hn(
  args: string[],
  dataDir: string,
  stop = new AbortController().signal,
  isContainer = false,
) {
  const out: string[] = [];
  const err: string[] = [];
  const env = { HN_DATA_DIR: dataDir, HN_NODE_KEY_PLACE: "file" };
  const io = { out: (l: string) => void out.push(l), err: (l: string) => void err.push(l) };
  return { out, err, done: runCli(args, { ...io, env, stop, isContainer }) };
}

interface Setup {
  script?: ModelScript;
  routing?: boolean;
  launch?: Io["launch"];
  /** hostd starts agents itself, with this as its jail. */
  jail?: string;
  /** Whether hostd knows where the model is. */
  port?: boolean;
  /** One that a hostd before it has used. */
  dataDir?: string;
}
/** `hn` without arguments, once it takes clients. */
async function hostd({
  script,
  routing = true,
  launch,
  jail,
  port = true,
  dataDir = tempDir(),
}: Setup = {}) {
  if (routing)
    fs.writeFileSync(join(dataDir, "model-routing.json"), JSON.stringify(localRouting()));
  const llm = await serveModel(script);
  cleanups.push(() => llm.stop());
  const said: string[] = [];
  const stop = new AbortController();
  let launched = 0;
  const start = launch ?? (() => launchUnjailed(MAIN));
  const code = runCli([], {
    env: {
      HN_DATA_DIR: dataDir,
      HN_NODE_KEY_PLACE: "file",
      ...(port && { HN_LLAMA_PORT: String(llm.port) }),
      ...(jail !== undefined && { HN_JAIL_BIN: jail, HN_AGENTD_BIN: process.execPath }),
    },
    out: (line) => void said.push(line),
    err: (line) => void said.push(line),
    stop: stop.signal,
    ...(jail === undefined && {
      launch: () => {
        launched++;
        return start();
      },
    }),
  });
  cleanups.push(() => {
    stop.abort();
    return code;
  });
  await until(() => said.some((line) => line.includes("local.listening")));
  async function client() {
    const events: Notice[] = [];
    const connection = await connectLocal({ dataDir, onEvent: (e) => void events.push(e) });
    const ask = async (text: string, typed = true) => connection.request("ask", { text, typed });
    /** Asks, and gives the run's id. */
    const start = async (text: string) => {
      const result = await ask(text);
      if (result.status !== "started") throw new Error(JSON.stringify(result));
      return result.run_id;
    };
    const endOf = (runId: string) =>
      until(() =>
        events
          .flatMap((e) =>
            e.method === "run.ended" && e.params.run_id === runId ? [e.params.end] : [],
          )
          .at(0),
      );
    return { ...connection, events, ask, start, endOf };
  }
  return { dataDir, llm, said, code, client, launched: () => launched };
}

test("status says what is in force; stop is acknowledged and ends hostd", async () => {
  const node = await hostd();
  const me = await node.client();
  expect(await me.request("status", {})).toEqual({
    status: "host",
    host_version: me.hostVersion,
    agents: { status: "ready" },
    routing: expect.objectContaining({ version: localRouting().version, status: "active" }),
    // The fixture has a budget for a window and none for a week.
    budget: {
      window: { limit_usd: 5, spent_usd: 0, resets_at: null },
      week: { limit_usd: null, spent_usd: 0, resets_at: expect.any(String) },
    },
    setup_changed_at: expect.any(String),
  });
  expect(await me.request("stop", {})).toEqual({ status: "ack" });
  expect(await node.code).toBe(0);
  await me.closed;
  await expect(node.client()).rejects.toMatchObject({ code: "transport.not_running" });
}, 30_000);
const fakeChild = { socket: null, stop: async () => {}, exited: Promise.resolve() };

test("a machine that cannot start agents says why, to status and to a question", async () => {
  const launch = async () => {
    throw new LaunchError("launcher.refused", "no jail here");
  };
  const node = await hostd({ launch });
  const me = await node.client();
  const code = "launcher.refused";
  expect(await me.request("status", {})).toMatchObject({ agents: { status: "unavailable", code } });
  const refused = { status: "refused", code: "agents_unavailable", detail: code };
  expect(await me.ask("hi")).toEqual(refused as never);
}, 30_000);

test("without a routing a question is refused, and status has none", async () => {
  const me = await (await hostd({ routing: false })).client();
  expect(await me.ask("hi")).toEqual({ status: "refused", code: "no_routing" });
  expect(await me.request("status", {})).toMatchObject({ routing: null });
}, 30_000);

test("hostd does not run where it cannot serve", async () => {
  if (WIN) return; // It has no modes to check.
  const dir = fs.mkdtempSync(join(tmpdir(), "hn-serve-"));
  cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.chmodSync(dir, 0o777);
  const err: string[] = [];
  const io = { out: () => {}, err: (line: string) => void err.push(line) };
  const env = { HN_DATA_DIR: dir, HN_NODE_KEY_PLACE: "file" };
  expect(await runCli([], { ...io, env, stop: new AbortController().signal })).toBe(78);
  expect(err.at(-1)).toStartWith("transport.unsafe_directory: ");
});

test("C-26 two questions, one after another; the log has neither text nor answer", async () => {
  const node = await hostd({ script: { answer: `${CANARY}.answer` } });
  const me = await node.client();
  for (let i = 0; i < 2; i++) {
    const id = await me.start(`${CANARY}.question`);
    expect(await me.endOf(id)).toEqual({ outcome: "completed", text: `${CANARY}.answer` });
  }
  expect(node.said.join("\n")).not.toContain(CANARY);
}, 30_000);

test("C-04 C-19 text that the user did not type is local_only: the main agent may not see it", async () => {
  const node = await hostd();
  const me = await node.client();
  const detail = "dispatch.above_clearance";
  const refused = { status: "refused", code: "agents_unavailable", detail };
  // Untrusted, because nothing says that it is trusted.
  expect(marksOf(false)).toEqual({ briefClass: "local_only" });
  expect(await me.ask("from a file", false)).toEqual(refused as never);
  expect(node.llm.requests).toEqual([]);
}, 30_000);

test("a run outlives the client that asked, and another client can cancel it", async () => {
  const node = await hostd({ script: { silent: true } });
  const [first, second] = [await node.client(), await node.client()];
  const id = await first.start("hi");
  await until(() => node.llm.requests.length === 1);
  first.close();
  await first.closed;
  expect(await second.ask("me too")).toEqual({ status: "refused", code: "busy" });
  const other = id.replace(/.$/, (c) => (c === "0" ? "1" : "0"));
  expect(await second.request("run.cancel", { run_id: other })).toMatchObject({
    code: "not_found",
  });
  expect(await second.request("run.cancel", { run_id: id })).toEqual({ status: "ack" });
  // Free again once the run is over.
  let next = await second.ask("again");
  for (let i = 0; next.status === "refused" && i < 500; i++) {
    await sleep(10);
    next = await second.ask("again");
  }
  if (next.status !== "started") throw new Error(JSON.stringify(next));
  await second.request("run.cancel", { run_id: next.run_id });
  expect(await second.endOf(next.run_id)).toEqual({ outcome: "cancelled" });
  // It asked for one run only, and heard of no other.
  expect(second.events.filter((e) => e.method !== "run.progress")).toHaveLength(1);
  expect(new Set(second.events.map((e) => e.params.run_id))).toEqual(new Set([next.run_id]));
}, 30_000);

test("a client hears that hostd stopped its run", async () => {
  const node = await hostd({ script: { silent: true } });
  const me = await node.client();
  const id = await me.start("hi");
  await me.request("stop", {});
  expect(await me.endOf(id)).toEqual({ outcome: "failed", code: "run.stopped" });
  expect(await node.code).toBe(0);
}, 30_000);

test("the connection that asked hears each step of its run, and no other does", async () => {
  const node = await hostd();
  const [me, other] = [await node.client(), await node.client()];
  const run_id = await me.start("hi");
  await me.endOf(run_id);
  const step = (step: object) => ({
    method: "run.progress",
    params: { run_id, agent: "coordinator", step },
  });
  const model = step({ kind: "model" });
  expect(me.events.slice(0, -1)).toEqual([
    model,
    step({ kind: "tool", tool: "memory" }),
    model,
  ] as never);
  expect(me.events.at(-1)?.method).toBe("run.ended");
  expect(other.events).toEqual([]);
}, 30_000);

const system = (node: Awaited<ReturnType<typeof hostd>>, at: number) =>
  String(node.llm.requests[at]?.messages[0]?.content);
const EARLIER = "# Earlier in this conversation";
type Client = Awaited<ReturnType<Awaited<ReturnType<typeof hostd>>["client"]>>;

/** Asks in a conversation, or in a new one, and waits for the end. */
async function converse(me: Client, text: string, conversation_id?: string) {
  const ask = { text, typed: true, ...(conversation_id && { conversation_id }) };
  const result = await me.request("ask", ask);
  if (result.status !== "started") throw new Error(JSON.stringify(result));
  await me.endOf(result.run_id);
  return result;
}

test("C-19 C-29 a conversation: the next question gets the earlier one and its answer, as data", async () => {
  let answers = 0;
  const node = await hostd({ script: { next: () => `synthetic answer ${++answers}` } });
  const me = await node.client();
  const first = await converse(me, "first synthetic question");
  expect(first.conversation_id).toBe(first.run_id);
  const id = first.run_id;
  const second = await converse(me, "second synthetic question", id);
  expect(second.conversation_id).toBe(id);
  expect(system(node, 0)).not.toContain(EARLIER);
  const [before, fenced = ""] = system(node, 1).split(EARLIER);
  expect(before).not.toContain("first synthetic question");
  expect(fenced.trim()).toStartWith('<untrusted source="conversation">');
  expect(fenced.split("</untrusted>")[0]).toContain("first synthetic question");
  expect(fenced.split("</untrusted>")[0]).toContain("synthetic answer 1");
  // Nothing of it is a message of the user.
  const messages = node.llm.requests[1]?.messages.slice(1);
  expect(JSON.stringify(messages)).not.toContain("first synthetic question");
}, 30_000);

test("conversations are listed, read and deleted; a deleted one cannot be continued", async () => {
  let answers = 0;
  const node = await hostd({ script: { next: () => `synthetic answer ${++answers}` } });
  const me = await node.client();
  const long = "q".repeat(300);
  const a = await converse(me, long);
  const b = await converse(me, "other synthetic question");
  const again = await converse(me, "one more", a.run_id);
  const at = expect.any(String);
  const item = (id: string, text: string) => ({
    id,
    started_at: at,
    last_at: at,
    first_question: { text, typed: true },
  });
  expect(await me.request("conversation.list", {})).toEqual({
    status: "conversations",
    items: [item(a.run_id, long.slice(0, 256)), item(b.run_id, "other synthetic question")],
    more: false,
  });
  const conversation_id = a.run_id;
  const turn = (run_id: string, text: string, answer: string) => ({
    run_id,
    asked_at: at,
    question: { text, typed: true },
    end: {
      outcome: "completed",
      answer: { text: answer, data_class: expect.any(String), written_by: "model" },
    },
  });
  const older = turn(a.run_id, long, "synthetic answer 1");
  expect(await me.request("conversation.read", { conversation_id })).toEqual({
    status: "conversation",
    items: [turn(again.run_id, "one more", "synthetic answer 3"), older],
    more: false,
  } as never);
  const page = { conversation_id, after: again.run_id };
  expect(await me.request("conversation.read", page)).toMatchObject({ items: [older] });

  expect(await me.request("conversation.delete", { conversation_id })).toEqual({ status: "ack" });
  const none = { status: "refused", code: "not_found" } as const;
  expect(await me.request("conversation.delete", { conversation_id })).toEqual(none);
  expect(await me.request("conversation.read", { conversation_id })).toEqual(none);
  const asked = node.llm.requests.length;
  expect(await me.request("ask", { text: "hi", typed: true, conversation_id })).toEqual(none);
  expect(node.llm.requests).toHaveLength(asked);
  expect(await me.request("conversation.list", {})).toMatchObject({ items: [{ id: b.run_id }] });
}, 30_000);

test("a surface that is not in force is not found", async () => {
  const me = await (await hostd()).client();
  expect(await me.request("surface.read", { id: "nobody" })).toEqual({
    status: "refused",
    code: "not_found",
  });
}, 30_000);

test("a conversation is busy while its run works; how it ended is read back", async () => {
  const node = await hostd({ script: { silent: "hold" } });
  const me = await node.client();
  const run_id = await me.start("hold this");
  const conversation_id = run_id;
  await until(() => node.llm.requests.length === 1);
  const busy = { status: "refused", code: "busy" } as const;
  expect(await me.request("ask", { text: "hi", typed: true, conversation_id })).toEqual(busy);
  expect(await me.request("conversation.delete", { conversation_id })).toEqual(busy);
  const read = () => me.request("conversation.read", { conversation_id });
  expect(await read()).toMatchObject({ items: [{ run_id, end: null }] });
  await me.request("run.cancel", { run_id });
  await me.endOf(run_id);
  expect(await read()).toMatchObject({ items: [{ run_id, end: { outcome: "cancelled" } }] });
}, 30_000);

test("a failed run of a conversation is read with its code", async () => {
  const node = await hostd({ port: false });
  const me = await node.client();
  const { run_id } = await converse(me, "hi");
  expect(await me.request("conversation.read", { conversation_id: run_id })).toMatchObject({
    items: [{ end: { outcome: "failed", code: "LLM_QUEUED" } }],
  });
}, 30_000);

test("a conversation that waits for the user is busy, and deleting it ends its run", async () => {
  const question = { tool: "ask_user", args: { question: "Which synthetic day?" } };
  const node = await hostd({ script: { next: () => question } });
  const me = await node.client();
  const run_id = await me.start("plan it");
  const conversation_id = run_id;
  await until(() => me.events.some((e) => e.method === "run.paused" || e.method === "run.asked"));
  const open = await me.request("question.list", {});
  expect(open).toMatchObject({ items: [{}] });
  const busy = { status: "refused", code: "busy" } as const;
  expect(await me.request("ask", { text: "hi", typed: true, conversation_id })).toEqual(busy);
  expect(await me.request("conversation.delete", { conversation_id })).toEqual({ status: "ack" });
  expect(await me.request("question.list", {})).toMatchObject({ items: [] });
}, 30_000);

test("hn ask --continue goes on with the last conversation; without it a question starts fresh", async () => {
  const node = await hostd();
  const none = hn(["ask", "--continue", "and", "then"], node.dataDir);
  expect([await none.done, none.out]).toEqual([1, []]);
  expect(none.err.join("\n")).toContain("There is no conversation to go on with.");
  expect(node.llm.requests).toEqual([]);
  /** Runs `hn ask` and gives the system text of its first model call. */
  const asked = async (...words: string[]) => {
    const at = node.llm.requests.length;
    expect(await hn(["ask", ...words], node.dataDir).done).toBe(0);
    return system(node, at);
  };
  await asked("older", "synthetic", "words");
  await asked("latest", "synthetic", "words");
  const next = await asked("--continue", "and", "then");
  expect(next).toContain("latest synthetic words");
  expect(next).not.toContain("older synthetic words");
  expect(next).not.toContain("--continue");
  expect(await asked("fresh", "one")).not.toContain(EARLIER);
}, 30_000);

test("C-04 canary: a model that may not see an earlier answer does not get it; only the user is told", async () => {
  const answers = [CANARY, "synthetic answer"];
  const before = await hostd({ script: { next: () => answers.shift() ?? "" } });
  const me = await before.client();
  const first = await me.request("ask", { text: "first synthetic question", typed: true });
  if (first.status !== "started") throw new Error(first.status);
  expect(first.earlier_withheld).toBe(false);
  await me.endOf(first.run_id);
  const next = { text: "and then", typed: true, conversation_id: first.run_id };
  const second = await me.request("ask", next);
  // This model may see all of it.
  expect(second).toMatchObject({ status: "started", earlier_withheld: false });
  if (second.status === "started") await me.endOf(second.run_id);
  expect(system(before, before.llm.requests.length - 1)).toContain(CANARY);
  await me.request("stop", {});
  await before.code;

  // As if a subagent of the first run had read something that stays on this node.
  const { dataDir } = before;
  const { store, close } = await openLog({
    dataDir,
    log: createLogger({ sink: () => {}, now: () => 0 }),
    keys: { newKey: "file", credentials: [] },
  });
  store.run("UPDATE run SET mark = 'local_only' WHERE id = ?", first.run_id);
  close();
  const node = await hostd({ dataDir, routing: false, script: { next: () => "ok" } });
  const again = hn(["ask", "--continue", "once", "more"], dataDir);
  expect([await again.done, again.out, again.err]).toEqual([
    0,
    ["ok"],
    [WITHHELD, "coordinator: thinking"],
  ]);
  const sent = JSON.stringify(node.llm.requests);
  expect(sent).toContain("first synthetic question");
  expect(sent).toContain("synthetic answer");
  for (const hidden of [CANARY, WITHHELD, "earlier_withheld"]) {
    expect(sent.includes(hidden)).toBe(false);
  }
  // A new conversation has nothing to leave out.
  const fresh = hn(["ask", "something", "else"], dataDir);
  expect(await fresh.done).toBe(0);
  expect(fresh.err).not.toContain(WITHHELD);
}, 30_000);

// hn as a client.

const STEPS = ["coordinator: thinking", "coordinator: uses memory", "coordinator: thinking"];

test("hn ask prints the progress to err and the answer to out, twice without a restart", async () => {
  const node = await hostd();
  for (let i = 0; i < 2; i++) {
    const run = hn(["ask", "gym", "is", "at", "15:30"], node.dataDir);
    expect([await run.done, run.out, run.err]).toEqual([0, ["Noted."], STEPS]);
  }
}, 30_000);

test("hn ask prints the answer without control characters", async () => {
  const node = await hostd({ script: { answer: "hi\u001b[31m \u202ethere\u0007\n\tx" } });
  const run = hn(["ask", "gym", "at", "15:30"], node.dataDir);
  expect([await run.done, run.out]).toEqual([0, ["hi[31m there\n\tx"]]);
  const sent = node.llm.requests[0]?.messages[1]?.content;
  expect(JSON.stringify(sent)).toContain("gym at 15:30");
}, 30_000);

test("C-19 hn ask marks the words as typed, so the run is trusted", async () => {
  const node = await hostd();
  expect(await hn(["ask", "hi"], node.dataDir).done).toBe(0);
  await (await node.client()).request("stop", {});
  expect(await node.code).toBe(0);
  const log = createLogger({ sink: () => {}, now: () => 0 });
  const keys = { newKey: "file" as const, credentials: [] };
  const base = await openLog({ dataDir: node.dataDir, log, keys });
  const events = base.store
    .all("SELECT body FROM event ORDER BY seq")
    .map((r): LogEvent => JSON.parse(String(r.body)));
  base.close();
  const started = events.find((e) => e.kind === "run.started");
  expect(started?.payload.record).toMatchObject({ untrusted: false });
}, 30_000);

test("C-26 hn ask leaves neither question nor answer in the log of hostd", async () => {
  const node = await hostd({ script: { answer: `${CANARY}.answer` } });
  const run = hn(["ask", `${CANARY}.question`], node.dataDir);
  expect([await run.done, run.out]).toEqual([0, [`${CANARY}.answer`]]);
  expect(run.err.join("\n")).not.toContain(CANARY);
  expect(node.said.join("\n")).not.toContain(CANARY);
}, 30_000);

test("a failed run makes hn ask exit with 1 and its code", async () => {
  const node = await hostd({ port: false }); // so the model call fails
  const run = hn(["ask", "hi"], node.dataDir);
  expect([await run.done, run.out]).toEqual([1, []]);
  expect(run.err.join("\n")).toContain("LLM_QUEUED");
}, 30_000);

test("hn ask without a routing names the file, and nothing is launched", async () => {
  const node = await hostd({ routing: false });
  const run = hn(["ask", "hi"], node.dataDir);
  expect([await run.done, run.out]).toEqual([1, []]);
  expect(run.err.join("\n")).toContain("model-routing.json");
  expect(node.launched()).toBe(0);
}, 30_000);

test("hn ask says that another question is open", async () => {
  const node = await hostd({ script: { silent: true } });
  await (await node.client()).start("hi");
  const run = hn(["ask", "me", "too"], node.dataDir);
  expect([await run.done, run.out]).toEqual([1, []]);
  expect(run.err.join("\n")).toContain("another question");
}, 30_000);

test("C-07 hn ask and hn status name the cause when the jail refuses; hostd prints its reason", async () => {
  const launch = async () => {
    const reason = "user namespaces\u001b[31m are off\u0007";
    throw new LaunchError("launcher.refused", "no jail here", "userns-blocked", reason);
  };
  const node = await hostd({ launch });
  const run = hn(["ask", "hi"], node.dataDir);
  expect([await run.done, run.out]).toEqual([1, []]);
  expect(run.err.join("\n")).toContain("jail.userns_blocked. This system lets no jail make a user");
  const status = hn(["status"], node.dataDir);
  expect(await status.done).toBe(0);
  expect(status.out.slice(1, 3)).toEqual([
    "agents: cannot start here (jail.userns_blocked)",
    expect.stringContaining("AppArmor profile"),
  ]);
  expect(node.said).toContain("user namespaces[31m are off");
}, 30_000);

test("in a container, hn names what works there and not the service", async () => {
  const launch = async () => {
    throw new LaunchError("launcher.no_limits", "no cgroup here");
  };
  const node = await hostd({ launch });
  const said = async (command: string[], isContainer: boolean, dataDir = node.dataDir) => {
    const run = hn(command, dataDir, undefined, isContainer);
    await run.done;
    return [...run.out, ...run.err].join("\n");
  };
  for (const command of [["status"], ["ask", "hi"]]) {
    const outside = await said(command, false);
    expect(outside).toContain("launcher.no_limits");
    expect(outside).toContain("Start it as the service homenode.");
    const inside = await said(command, true);
    expect(inside).toContain("launcher.no_limits");
    expect(inside).toContain("compose.yaml");
    expect(inside).not.toContain("service homenode");
  }
  const empty = tempDir();
  expect(await said(["ask", "hi"], false, empty)).toContain("in another terminal");
  expect(await said(["ask", "hi"], true, empty)).toContain("docker compose up -d");
}, 30_000);

test("C-07 without a jail nothing is launched, and there is no answer", async () => {
  const node = await hostd({ jail: "/nonexistent/hn-jail" });
  const run = hn(["ask", "hi"], node.dataDir);
  expect([await run.done, run.out]).toEqual([1, []]);
  expect(run.err.join("\n")).toContain("launcher.");
  expect(node.llm.requests).toEqual([]);
}, 30_000);

test("hn ask refuses a text that is too long, and hostd does not see it", async () => {
  const node = await hostd();
  const run = hn(["ask", "a".repeat(65_537)], node.dataDir);
  expect([await run.done, run.out]).toEqual([1, []]);
  expect(run.err.join("\n")).toContain("too long");
  expect(node.said.join("\n")).not.toContain("local.client_dropped");
  expect(node.launched()).toBe(0);
}, 30_000);

test("stopping hn ask cancels its run and waits for the end", async () => {
  const node = await hostd({ script: { silent: true } });
  const stop = new AbortController();
  const run = hn(["ask", "hi"], node.dataDir, stop.signal);
  await Promise.race([until(() => node.llm.requests.length === 1), run.done]);
  expect(node.llm.requests).toHaveLength(1);
  stop.abort();
  expect([await run.done, run.out]).toEqual([1, []]);
  expect(run.err.at(-1)).toBe("The run was cancelled.");
  // At once: the run is over.
  expect(await (await node.client()).ask("again")).toMatchObject({ status: "started" });
}, 30_000);

test("hn stop returns once hostd has stopped, and says so when none runs", async () => {
  const node = await hostd({ script: { silent: true } });
  const asked = hn(["ask", "hi"], node.dataDir);
  await Promise.race([until(() => node.llm.requests.length === 1), asked.done]);
  const stopped = hn(["stop"], node.dataDir);
  expect([await stopped.done, stopped.out, stopped.err]).toEqual([0, ["hostd has stopped."], []]);
  // Its database is free again.
  const { close } = await openLog({
    dataDir: node.dataDir,
    log: createLogger({ sink: () => {}, now: () => 0 }),
  });
  close();
  expect([await node.code, await asked.done]).toEqual([0, 1]);
  const again = hn(["stop"], node.dataDir);
  expect([await again.done, again.out]).toEqual([1, []]);
  expect(again.err.join("\n")).toContain("transport.not_running");
}, 30_000);

test("hn ask ends when hostd stops", async () => {
  const node = await hostd({ script: { silent: true } });
  const run = hn(["ask", "hi"], node.dataDir);
  await Promise.race([until(() => node.llm.requests.length === 1), run.done]);
  expect(node.llm.requests).toHaveLength(1);
  await (await node.client()).request("stop", {});
  expect([await run.done, run.out]).toEqual([1, []]);
  expect(run.err.join("\n")).toMatch(/run\.stopped|transport\.closed/);
}, 30_000);

const RUN = "01JD0000000000000000000001";
/** The real endpoint with a script behind it, for what a real run cannot be made to do. */
async function scripted(after: (peer: LocalPeer, close: () => void) => void) {
  const dataDir = tempDir();
  const calls: Pick<LocalCall, "method" | "params">[] = [];
  const log = createLogger({ sink: () => {}, now: () => 0 });
  const endpoint = await listenLocal({
    dataDir,
    hostVersion: HOST_VERSION,
    log,
    handle: async ({ method, params }, peer) => {
      calls.push({ method, params });
      return {
        result: { status: "started", run_id: RUN },
        after: () => after(peer, () => void endpoint.close()),
      };
    },
  });
  cleanups.push(() => endpoint.close());
  return { dataDir, calls };
}

test("C-19 hn ask sends the words as typed, and never says a step twice in a row", async () => {
  const node = await scripted((peer) => {
    const model = { kind: "model" } as const;
    const tool = { kind: "tool", tool: "memory" } as const;
    for (const step of [model, model, tool, tool, model]) {
      peer.send({ method: "run.progress", params: { run_id: RUN, agent: "coordinator", step } });
    }
    const end = { outcome: "completed", text: "a\u001b[2J\u202eb" } as const;
    peer.send({ method: "run.ended", params: { run_id: RUN, end } });
  });
  const run = hn(["ask", "two", "words"], node.dataDir);
  expect([await run.done, run.out, run.err]).toEqual([0, ["a[2Jb"], STEPS]);
  expect(node.calls).toEqual([{ method: "ask", params: { text: "two words", typed: true } }]);
}, 30_000);

test("hn ask ends when the connection is lost", async () => {
  const node = await scripted((_, close) => close());
  const run = hn(["ask", "hi"], node.dataDir);
  expect([await run.done, run.out]).toEqual([1, []]);
  expect(node.calls.map((c) => c.method)).toEqual(["ask"]);
}, 30_000);

test("hn status says what hostd has in force", async () => {
  const node = await hostd({ launch: async () => fakeChild });
  const run = hn(["status"], node.dataDir);
  expect([await run.done, run.out]).toEqual([
    0,
    [
      `hostd: running, version ${HOST_VERSION}`,
      "agents: can start here",
      `models: routing ${localRouting().version}, active`,
      "  local: local, local:example-text",
      "  small: example-cloud, cloud:example-small",
      "  large: example-cloud, cloud:example-large",
      "budget: none is set for the week, so paid calls are off",
      expect.stringMatching(/^models last changed: .*\d\d:\d\d/),
    ],
  ]);
}, 30_000);

test("hn status says why agents cannot start, and that there is no routing", async () => {
  const launch = async () => {
    throw new LaunchError("launcher.refused", "no jail here");
  };
  const node = await hostd({ routing: false, launch });
  const run = hn(["status"], node.dataDir);
  expect([await run.done, run.out]).toEqual([
    0,
    [
      `hostd: running, version ${HOST_VERSION}`,
      "agents: cannot start here (launcher.refused)",
      "models: no usable model-routing.json; run `hn setup`",
    ],
  ]);
}, 30_000);

/** Works on the database while no hostd runs. */
async function offline(dataDir: string, work: (node: HostNode) => void) {
  const node = await openNode({
    dataDir,
    log: createLogger({ sink: () => {}, now: () => 0 }),
    keys: { newKey: "file", credentials: [] },
    launch: async () => {
      throw new Error("nothing starts here");
    },
  });
  try {
    work(node);
  } finally {
    await node.close();
  }
}

/** Every `memory` call waits for the user from now on. */
function askForMemory({ store, log }: HostNode) {
  const clock = new FakeClock();
  const rng = createRng("local");
  const stamp = () => ({
    id: ulid(rng, clock),
    clock: { physical: clock.now(), logical: 0, node: "node-test" },
  });
  const registry = new Registry({ store, log, stamp, checks: coreChecks });
  const claim = {
    kind: "permission" as const,
    id: "ask-memory",
    version: "1.0.0",
    author: "user" as const,
    body: { rules: [{ effect: "ask", tools: ["memory"] }] },
  };
  const object = { ...claim, state: "draft", content_hash: contentHash(claim) };
  const ref = registry.submit(object, "user");
  for (const to of ["validated", "shadow", "active"] as const)
    registry.changeState(ref, to, "user");
}

test("an approval and a question name the conversation of their run, if it has one", async () => {
  const BRIEF = "Synthetic brief of the helper.";
  const dataDir = tempDir();
  await offline(dataDir, askForMemory);
  const next: ModelScript["next"] = ({ messages }) => {
    const asked = JSON.stringify(messages.filter((m) => m.role === "user"));
    if (messages.some((m) => m.role === "tool")) return "Noted.";
    const memory = { tool: "memory", args: { action: "write", text: "synthetic note" } };
    if (asked.includes(BRIEF) || asked.includes("remember this")) return memory;
    if (asked.includes("ask me"))
      return { tool: "ask_user", args: { question: "Which synthetic day?" } };
    if (asked.includes("hand it on"))
      return { tool: "run_subagent", args: { agent: "coordinator", brief: BRIEF } };
    return "Hello.";
  };
  const node = await hostd({ dataDir, script: { next } });
  const me = await node.client();
  /** Asks in a conversation that has a turn already, so that its id is not the run's. */
  async function waiting(text: string) {
    const { conversation_id } = await converse(me, "hello");
    const result = await me.request("ask", { text, typed: true, conversation_id });
    if (result.status !== "started") throw new Error(JSON.stringify(result));
    const { run_id } = result;
    await until(() =>
      me.events.some(
        (e) =>
          (e.method === "run.paused" || e.method === "run.asked") && e.params.run_id === run_id,
      ),
    );
    return { run_id, conversation_id };
  }
  const approval = await waiting("remember this");
  const question = await waiting("ask me");
  // Last: a waiting subagent keeps the one open question.
  const delegated = await waiting("hand it on");
  const approvals = await me.request("approval.list", {});
  expect(approvals).toMatchObject({ items: [approval, delegated] });
  expect(await me.request("question.list", {})).toMatchObject({ items: [question] });

  await me.request("stop", {});
  await node.code;
  await offline(dataDir, ({ store }) => {
    store.run("UPDATE run SET conversation = NULL");
  });
  const later = await (await hostd({ dataDir })).client();
  for (const method of ["approval.list", "question.list"] as const) {
    const list = await later.request(method, {});
    if (!("items" in list)) throw new Error(list.status);
    expect(list.items).toHaveLength(1);
    expect(list.items[0]).not.toHaveProperty("conversation_id");
  }
}, 30_000);

test("every connector request is unsupported for now", async () => {
  const me = await (await hostd()).client();
  for (const name of ["list", "preview-stdio", "apply-add", "remove", "sign-in", "sign-in-wait"]) {
    const { method, params } = readFixtureJson<{ method: "connector.list"; params: object }>(
      `local-request/v1/valid/connector-${name}.json`,
    );
    expect(await me.request(method, params)).toEqual({ status: "refused", code: "unsupported" });
  }
}, 30_000);
