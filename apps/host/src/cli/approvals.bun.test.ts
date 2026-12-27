// Approvals and memory through a running hostd: the local protocol and `hn`. Without a jail, with a scripted model.
import { afterEach, expect, test } from "bun:test";
import * as fs from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLogger } from "@hn/log";
import type { DataClass } from "@hn/spec-schema";
import {
  createRng,
  FakeClock,
  launchUnjailed,
  localRouting,
  type ModelScript,
  serveModel,
  ulid,
} from "@hn/testkit";
import type { RunRecord } from "../harness/dispatch/index";
import { LaunchError } from "../launcher/index";
import { coreChecks } from "../registry/core-pack";
import { contentHash, Registry } from "../registry/index";
import { connectLocal, type Notice } from "../transport/index";
import { runCli } from "./index";
import { type Answer, type HostNode, openNode } from "./node";

const MAIN = join(import.meta.dir, "../../../agentd/src/main.ts");
const CANARY = "zzcanaryqqqqqqqq";
const NOTE = "gym is at 15:30 on weekdays";
const ARGS = { action: "write", text: NOTE };
const BRIEF = "Keep the gym time of the synthetic user.";
/** Well formed, and of nothing. */
const UNKNOWN = "01JD0000000000000000000009";
/** No run can start on Windows yet, as in local.bun.test.ts. */
const WIN = process.platform === "win32";
const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const clean of cleanups.splice(0).reverse()) await clean();
});
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
async function until<T>(get: () => T | Promise<T>): Promise<NonNullable<T>> {
  for (let i = 0; i < 1000; i++) {
    const got = await get();
    if (got) return got;
    await sleep(10);
  }
  throw new Error("condition never held");
}

const clock = new FakeClock();
const rng = createRng("approvals");
const newId = () => ulid(rng, clock);

/** `hn <args>` as a client of the hostd of `dataDir`. */
function hn(args: string[], dataDir: string) {
  const out: string[] = [];
  const err: string[] = [];
  const env = { HN_DATA_DIR: dataDir, HN_NODE_KEY_PLACE: "file" };
  const io = { out: (l: string) => void out.push(l), err: (l: string) => void err.push(l) };
  const done = runCli(args, { ...io, env, stop: new AbortController().signal });
  /** Exit code, stdout and stderr. */
  const all = async () => [await done, out.join("\n"), err.join("\n")] as const;
  return { out, err, done, all };
}

/** What is in the database before hostd starts. */
async function prepare(dataDir: string, work: (node: HostNode) => void | Promise<void>) {
  const node = await openNode({
    dataDir,
    log: createLogger({ sink: () => {}, now: () => 0 }),
    keys: { newKey: "file", credentials: [] },
    launch: async () => {
      throw new Error("nothing starts here");
    },
  });
  try {
    await work(node);
  } finally {
    await node.close();
  }
}

/** Every `memory` call waits for the user from now on. */
function askForMemory({ store, log }: HostNode) {
  const stamp = () => ({
    id: newId(),
    clock: { physical: clock.now(), logical: 0, node: "node-test" },
  });
  const registry = new Registry({ store, log, stamp, checks: coreChecks });
  const body = { rules: [{ effect: "ask", tools: ["memory"] }] };
  const claim = {
    kind: "permission" as const,
    id: "ask-memory",
    version: "1.0.0",
    author: "user" as const,
    body,
  };
  const object = { ...claim, state: "draft", content_hash: contentHash(claim) };
  const ref = registry.submit(object, "user");
  for (const to of ["validated", "shadow", "active"] as const) {
    registry.changeState(ref, to, "user");
  }
}

/** A data directory and a model. `start` runs `hn` without arguments on it, as often as wanted. */
async function machine({
  script,
  rule = true,
  serve,
}: {
  script?: ModelScript;
  rule?: boolean;
  serve?: () => Promise<Pick<Awaited<ReturnType<typeof serveModel>>, "port" | "stop">>;
} = {}) {
  const dataDir = fs.mkdtempSync(join(tmpdir(), "hn-appr-"));
  cleanups.push(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const route = (routing: object) =>
    fs.writeFileSync(join(dataDir, "model-routing.json"), JSON.stringify(routing));
  route(localRouting());
  if (rule) await prepare(dataDir, askForMemory);
  const llm = (await (serve?.() ?? serveModel(script))) as Awaited<ReturnType<typeof serveModel>>;
  cleanups.push(() => llm.stop());
  const said: string[] = [];
  const state = {
    launched: 0,
    isBroken: false,
    /** An agentd is killed as soon as it has started. */
    isDying: false,
    /** Every launch waits for this. */
    held: undefined as Promise<void> | undefined,
  };
  async function launch() {
    state.launched++;
    await state.held;
    if (state.isBroken) throw new LaunchError("launcher.refused", "no jail here");
    const child = await launchUnjailed(MAIN);
    // Not awaited: its end is not heard yet when hostd gets the child.
    if (state.isDying) void child.stop();
    return child;
  }
  /** Holds every launch until the returned function is called. */
  function hold() {
    const gate = Promise.withResolvers<void>();
    state.held = gate.promise;
    const release = () => {
      state.held = undefined;
      gate.resolve();
    };
    // Cleanups run backwards, so no hostd waits for a held launch when it is stopped.
    cleanups.push(release);
    return release;
  }
  async function start() {
    const stop = new AbortController();
    const from = said.length;
    const code = runCli([], {
      env: { HN_DATA_DIR: dataDir, HN_NODE_KEY_PLACE: "file", HN_LLAMA_PORT: String(llm.port) },
      out: (line) => void said.push(line),
      err: (line) => void said.push(line),
      stop: stop.signal,
      launch,
    });
    const end = () => {
      stop.abort();
      return code;
    };
    cleanups.push(end);
    await until(() => said.slice(from).some((line) => line.includes("local.listening")));
    return end;
  }
  return { dataDir, llm, said, state, route, start, launch, hold };
}

/** A local client of the hostd of `dataDir`. */
async function client(dataDir: string) {
  const events: Notice[] = [];
  const connection = await connectLocal({ dataDir, onEvent: (e) => void events.push(e) });
  cleanups.push(() => connection.close());
  const { request } = connection;
  const ask = (text: string) => request("ask", { text, typed: true });
  const start = async (text: string) => {
    const result = await ask(text);
    if (result.status !== "started") throw new Error(JSON.stringify(result));
    return result.run_id;
  };
  const endsOf = (runId: string) =>
    events.flatMap((e) =>
      e.method === "run.ended" && e.params.run_id === runId ? [e.params.end] : [],
    );
  const endOf = (runId: string) => until(() => endsOf(runId).at(0));
  /** Asks, and waits for the approval that the run needs. */
  const pause = async (text = "Remember my gym time.") => {
    const run = await start(text);
    const paused = await until(() =>
      events.find((e) => e.method === "run.paused" && e.params.run_id === run),
    );
    if (paused.method !== "run.paused") throw new Error("not paused");
    return { run, id: paused.params.approvals[0] as string };
  };
  const approvals = async (after?: string) => {
    const result = await request("approval.list", { ...(after && { after }) });
    if (result.status !== "approvals") throw new Error(JSON.stringify(result));
    return result;
  };
  const notes = async (after?: string) => {
    const result = await request("memory.list", { ...(after && { after }) });
    if (result.status !== "memory") throw new Error(JSON.stringify(result));
    return result;
  };
  const decide = (approval_id: string, decision: "approved" | "rejected" = "approved") =>
    request("approval.decide", { approval_id, decision });
  return { ...connection, events, ask, start, endsOf, endOf, pause, approvals, notes, decide };
}

async function running(options: Parameters<typeof machine>[0] = {}) {
  const box = await machine(options);
  const stop = await box.start();
  return { ...box, stop, me: await client(box.dataDir) };
}

const refused = (code: string, detail?: string) =>
  ({ status: "refused", code, ...(detail !== undefined && { detail }) }) as never;
const completed = { outcome: "completed", text: "Noted." } as const;
const progress = (run_id: string, step: object) => ({
  method: "run.progress",
  params: { run_id, agent: "coordinator", step },
});
const stepsOfResume = (run: string) => [
  progress(run, { kind: "tool", tool: "memory" }),
  progress(run, { kind: "model" }),
];
const ended = (run_id: string) => ({ method: "run.ended", params: { run_id, end: completed } });

// The protocol.

test.skipIf(WIN)(
  "approval.list has the waiting calls, oldest first, with run, agent, exact arguments, risk and reason",
  async () => {
    const node = await running();
    expect(await node.me.approvals()).toEqual({ status: "approvals", items: [], more: false });
    const first = await node.me.pause();
    const second = await node.me.pause("And once more.");
    const item = ({ run, id }: { run: string; id: string }) => ({
      id,
      run_id: run,
      agent: "coordinator",
      tool: "memory",
      args: ARGS,
      risk: "draft",
      reason: expect.stringMatching(/\S/),
    });
    expect(await node.me.approvals()).toEqual({
      status: "approvals",
      items: [item(first), item(second)],
      more: false,
    } as never);
    expect((await node.me.approvals(first.id)).items).toEqual([item(second)] as never);
    expect(await node.me.approvals(second.id)).toMatchObject({ items: [], more: false });
  },
  30_000,
);

test.skipIf(WIN)(
  "C-13 an approved run goes on in a fresh agentd, and its one approval is used exactly once",
  async () => {
    const node = await running();
    const { run, id } = await node.me.pause();
    const before = node.state.launched;
    const before_events = node.me.events.length;
    expect(await node.me.decide(id)).toEqual({ status: "started", run_id: run });
    expect(await node.me.endOf(run)).toEqual(completed);
    await sleep(100);
    // It asked and it decided, and hears each event once.
    expect(node.me.events.slice(before_events)).toEqual([
      ...stepsOfResume(run),
      ended(run),
    ] as never);
    expect(node.state.launched).toBe(before + 1);
    expect(await node.me.notes()).toMatchObject({ items: [{ text: NOTE, state: "active" }] });
    expect((await node.me.approvals()).items).toEqual([]);
    expect(await node.me.decide(id)).toEqual(refused("not_pending"));
  },
  30_000,
);

test.skipIf(WIN)(
  "the connection that asked and the one that decided both hear the rest of the run",
  async () => {
    const node = await running();
    const { run, id } = await node.me.pause();
    const other = await client(node.dataDir);
    const before = node.me.events.length;
    expect(await other.decide(id)).toEqual({ status: "started", run_id: run });
    await node.me.endOf(run);
    await other.endOf(run);
    await sleep(100);
    const rest = [...stepsOfResume(run), ended(run)] as never;
    expect(other.events).toEqual(rest);
    expect(node.me.events.slice(before)).toEqual(rest);
  },
  30_000,
);

test.skipIf(WIN)(
  "C-13 a rejected call does not run, the run still completes, and the approval is not pending",
  async () => {
    const node = await running();
    const { run, id } = await node.me.pause();
    expect(await node.me.decide(id, "rejected")).toEqual({ status: "started", run_id: run });
    expect(await node.me.endOf(run)).toEqual(completed);
    expect((await node.me.notes()).items).toEqual([]);
    expect((await node.me.approvals()).items).toEqual([]);
    expect(JSON.stringify(node.llm.requests.at(-1)?.messages)).toContain("rejected");
    // Rejected and delivered.
    expect(await node.me.decide(id)).toEqual(refused("not_pending"));
    expect(await node.me.decide(id, "rejected")).toEqual(refused("not_pending"));
  },
  30_000,
);

test("C-13 approval.decide of an unknown id is not_found", async () => {
  const { me } = await running({ rule: false });
  expect(await me.decide(UNKNOWN)).toEqual(refused("not_found"));
}, 30_000);

test.skipIf(WIN)(
  "a decision while another question is open is busy, and nothing is decided",
  async () => {
    const node = await running({ script: { silent: "hang" } });
    const { run, id } = await node.me.pause();
    const open = await node.me.start("hang");
    expect(await node.me.decide(id)).toEqual(refused("busy"));
    expect((await node.me.approvals()).items.map((a) => a.id)).toEqual([id]);
    await node.me.request("run.cancel", { run_id: open });
    await node.me.endOf(open);
    // Free again once the other run is over.
    const answer = await until(async () => {
      const result = await node.me.decide(id);
      return result.status === "refused" ? undefined : result;
    });
    expect(answer).toEqual({ status: "started", run_id: run });
    expect(await node.me.endOf(run)).toEqual(completed);
  },
  30_000,
);

test.skipIf(WIN)(
  "without an active routing a decision is refused no_routing, and nothing is decided",
  async () => {
    const node = await running();
    const { id } = await node.me.pause();
    await node.stop();
    // hostd reads the file once, at its start.
    node.route({ ...localRouting(), status: "draft" });
    await node.start();
    const me = await client(node.dataDir);
    expect(await me.decide(id)).toEqual(refused("no_routing"));
    expect((await me.approvals()).items.map((a) => a.id)).toEqual([id]);
  },
  30_000,
);

test.skipIf(WIN)(
  "a kept decision is tried 3 times; the same one tries again, the opposite one is refused",
  async () => {
    const node = await running();
    const { run, id } = await node.me.pause();
    node.state.isBroken = true;
    const before = node.state.launched;
    const unavailable = refused("agents_unavailable", "launcher.refused");
    expect(await node.me.decide(id)).toEqual(unavailable);
    expect(node.state.launched).toBe(before + 3);
    expect((await node.me.approvals()).items).toEqual([]);
    await sleep(300);
    expect(node.state.launched).toBe(before + 3);
    expect(await node.me.decide(id, "rejected")).toEqual(refused("not_pending"));
    expect(await node.me.decide(id)).toEqual(unavailable);
    node.state.isBroken = false;
    expect(await node.me.decide(id)).toEqual({ status: "started", run_id: run });
    expect(await node.me.endOf(run)).toEqual(completed);
    expect((await node.me.notes()).items).toHaveLength(1);
  },
  30_000,
);

test.skipIf(WIN)(
  "a restarted hostd delivers a kept decision by itself, in at most 3 tries, and serves on",
  async () => {
    const node = await running();
    const { id } = await node.me.pause();
    node.state.isBroken = true;
    expect(await node.me.decide(id)).toEqual(refused("agents_unavailable", "launcher.refused"));
    await node.stop();
    const before = node.state.launched;
    const stop = await node.start();
    await until(() => node.state.launched >= before + 3);
    await sleep(300);
    expect(node.state.launched).toBe(before + 3);
    expect((await (await client(node.dataDir)).approvals()).items).toEqual([]);
    await stop();
    node.state.isBroken = false;
    await node.start();
    const me = await client(node.dataDir);
    const note = await until(async () => (await me.notes()).items.at(0));
    expect(note.text).toBe(NOTE);
  },
  30_000,
);

test.skipIf(WIN)(
  "an approval survives a restart of hostd, and the answer arrives after it",
  async () => {
    const node = await running();
    const { run, id } = await node.me.pause();
    await node.stop();
    await node.start();
    const me = await client(node.dataDir);
    expect((await me.approvals()).items).toMatchObject([{ id, run_id: run, args: ARGS }]);
    expect(await me.decide(id)).toEqual({ status: "started", run_id: run });
    expect(await me.endOf(run)).toEqual(completed);
    expect((await me.notes()).items).toMatchObject([{ text: NOTE }]);
  },
  30_000,
);

test.skipIf(WIN)(
  "a subagent that waits keeps the question open, and goes on in the same agentd",
  async () => {
    const node = await running({ script: { delegate: BRIEF } });
    const { run, id } = await node.me.pause();
    expect((await node.me.approvals()).items).toMatchObject([
      { id, run_id: run, agent: "coordinator", tool: "memory", args: ARGS },
    ]);
    expect(await node.me.ask("me too")).toEqual(refused("busy"));
    const before = node.state.launched;
    const other = await client(node.dataDir);
    expect(await other.decide(id)).toEqual({ status: "started", run_id: run });
    expect(await node.me.endOf(run)).toEqual(completed);
    expect(await other.endOf(run)).toEqual(completed);
    await sleep(100);
    expect([node.me.endsOf(run), other.endsOf(run)]).toEqual([[completed], [completed]]);
    expect(node.state.launched).toBe(before);
    expect((await node.me.notes()).items).toMatchObject([{ owner: "coordinator", text: NOTE }]);
  },
  30_000,
);

test.skipIf(WIN)(
  "C-13 stopping hostd while a subagent waits ends the run and closes its approval",
  async () => {
    const node = await running({ script: { delegate: BRIEF } });
    const { run, id } = await node.me.pause();
    // It waits: the question is still open.
    expect(await node.me.ask("me too")).toEqual(refused("busy"));
    expect(node.me.endsOf(run)).toEqual([]);
    await node.stop();
    expect(await node.me.endOf(run)).toEqual({ outcome: "failed", code: "run.stopped" });
    await node.start();
    const me = await client(node.dataDir);
    expect((await me.approvals()).items).toEqual([]);
    expect(await me.decide(id)).toEqual(refused("not_pending"));
  },
  30_000,
);

test.skipIf(WIN)(
  "C-19 a global note that an agent writes is a candidate until memory.promote",
  async () => {
    const node = await running({ rule: false, script: { memory: { ...ARGS, global: true } } });
    await node.me.endOf(await node.me.start("Remember my gym time."));
    const [note] = (await node.me.notes()).items;
    expect(note).toMatchObject({ owner: null, state: "candidate", text: NOTE });
    const id = note?.id as string;
    expect(await node.me.request("memory.promote", { id })).toEqual({ status: "ack" });
    expect((await node.me.notes()).items).toMatchObject([{ id, state: "active" }]);
  },
  30_000,
);

type Plant = [text: string, how: "user" | "agent" | "candidate", dataClass?: DataClass];
/** A hostd whose database has these notes already. */
async function withNotes(plants: readonly Plant[]) {
  const box = await machine({ rule: false });
  let planted: ReturnType<HostNode["memory"]["list"]> = [];
  await prepare(box.dataDir, async ({ memory }) => {
    for (const [text, how, dataClass = "shareable"] of plants) {
      const run = { id: newId(), agent: "coordinator", untrusted: false, mark: dataClass };
      if (how === "user") memory.add(text, dataClass);
      else memory.write(run as RunRecord, { text, global: how === "candidate" });
      // Ids of the same millisecond have no order.
      await sleep(2);
    }
    planted = memory.list();
  });
  await box.start();
  return { ...box, planted, me: await client(box.dataDir) };
}

test("memory.list gives notes in pages of at most 50", async () => {
  const plants = Array.from({ length: 53 }, (_, i): Plant => [`Synthetic note ${i}`, "user"]);
  const { me, planted } = await withNotes(plants);
  const items = planted.map(({ dataClass, ...rest }) => ({ ...rest, data_class: dataClass }));
  const first = await me.notes();
  expect(first).toEqual({ status: "memory", items: items.slice(0, 50), more: true });
  const last = first.items.at(-1)?.id;
  expect(await me.notes(last)).toEqual({ status: "memory", items: items.slice(50), more: false });
}, 30_000);

test("C-19 memory.promote takes a candidate only, and memory.discard removes a note", async () => {
  const { me, planted } = await withNotes([
    ["Proposed for everyone.", "candidate"],
    ["Said by the user.", "user"],
  ]);
  const idOf = (state: string) => planted.find((e) => e.state === state)?.id as string;
  const [candidate, active] = [idOf("candidate"), idOf("active")];
  const promote = (id: string) => me.request("memory.promote", { id });
  const discard = (id: string) => me.request("memory.discard", { id });
  expect(await promote(active)).toEqual(refused("not_found"));
  expect(await promote(UNKNOWN)).toEqual(refused("not_found"));
  expect(await promote(candidate)).toEqual({ status: "ack" });
  expect((await me.notes()).items.map((n) => n.state)).toEqual(["active", "active"]);
  expect(await discard(candidate)).toEqual({ status: "ack" });
  expect((await me.notes()).items.map((n) => n.id)).toEqual([active]);
  expect(await discard(candidate)).toEqual(refused("not_found"));
  expect(await discard(UNKNOWN)).toEqual(refused("not_found"));
}, 30_000);

// The command line.

/** One approval as `hn` shows it. `shownReason` is whatever hostd says. */
const block = (id: string, args: string, shownReason: string) =>
  [
    id,
    "  tool: memory",
    "  agent: coordinator",
    "  risk: draft",
    `  reason: ${shownReason}`,
    `  arguments: ${args.replaceAll("\n", "\n  ")}`,
  ].join("\n");
const reasonIn = (out: string) => /^ {2}reason: (\S.*)$/m.exec(out)?.[1] ?? "(no reason line)";
/** Either case is a right escape. */
const lowerEscapes = (text: string) => text.replace(/\\u[0-9A-Fa-f]{4}/g, (e) => e.toLowerCase());
const escaped = (char: string) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`;
/** C0 but the newline, DEL, C1, bidi overrides and isolates, zero-width, line separators, lone surrogates. */
const HIDDEN =
  /(?!\n)[\p{Cc}\p{Cs}\u200b-\u200f\u2028\u2029\u202a-\u202e\u2060\u2066-\u2069\ufeff]/gu;

test("hn approvals says that nothing waits", async () => {
  const node = await running({ rule: false });
  expect(await hn(["approvals"], node.dataDir).all()).toEqual([
    0,
    "Nothing waits for your approval.",
    "",
  ]);
}, 30_000);

test.skipIf(WIN)(
  "hn approvals shows each waiting call with tool, agent, risk, reason and arguments",
  async () => {
    const node = await running();
    const first = await node.me.pause();
    const second = await node.me.pause("And once more.");
    const [code, out, err] = await hn(["approvals"], node.dataDir).all();
    const args = JSON.stringify(ARGS, null, 2);
    const shown = [first, second].map(({ id }) => block(id, args, reasonIn(out))).join("\n");
    expect([code, out]).toEqual([0, shown]);
    expect(err).toContain("hn approve <id>");
  },
  30_000,
);

test.skipIf(WIN)(
  "hn approvals shows invisible characters as escapes, and no argument can fake a line",
  async () => {
    const text = [
      "a\u001b[31m\u0007\b\r\t\u007f\u009b",
      "\u202a\u202e\u2066\u2069\u200b\u200d\u2060\ufeff\u2028\u2029\ud800z",
      `\n${UNKNOWN}\n  tool: query`,
    ].join("");
    const node = await running({ script: { memory: { action: "write", text } } });
    const { id } = await node.me.pause();
    const [code, out] = await hn(["approvals"], node.dataDir).all();
    expect(out.match(HIDDEN)).toBeNull();
    const args = JSON.stringify({ action: "write", text }, null, 2).replace(HIDDEN, escaped);
    expect([code, lowerEscapes(out)]).toEqual([0, block(id, args, reasonIn(out))]);
  },
  30_000,
);

test.skipIf(WIN)(
  "hn ask whose run pauses shows its own waiting call and how to approve it",
  async () => {
    const node = await running();
    const earlier = await node.me.pause();
    const asked = await hn(["ask", "Remember", "my", "gym", "time."], node.dataDir).all();
    const [, list] = await hn(["approvals"], node.dataDir).all();
    const id = (await node.me.approvals(earlier.id)).items[0]?.id as string;
    expect(asked.slice(0, 2)).toEqual([1, ""]);
    expect(asked[2]).toContain(block(id, JSON.stringify(ARGS, null, 2), reasonIn(list)));
    expect(asked[2]).toContain(`hn approve ${id}`);
    expect(asked[2]).not.toContain(earlier.id);
  },
  30_000,
);

test.skipIf(WIN)(
  "hn approve and hn reject decide one call and show the answer, with a lower-case id too",
  async () => {
    const node = await running();
    const first = await node.me.pause();
    const second = await node.me.pause("And once more.");
    const steps = "coordinator: uses memory\ncoordinator: thinking";
    const approved = hn(["approve", first.id.toLowerCase()], node.dataDir);
    expect(await approved.all()).toEqual([0, "Noted.", steps]);
    expect((await node.me.approvals()).items.map((a) => a.id)).toEqual([second.id]);
    expect((await node.me.notes()).items).toHaveLength(1);
    const [code, out] = await hn(["reject", second.id], node.dataDir).all();
    expect([code, out]).toEqual([0, "Noted."]);
    expect((await node.me.approvals()).items).toEqual([]);
    expect((await node.me.notes()).items).toHaveLength(1);
    const again = await hn(["approve", first.id], node.dataDir).all();
    expect(again.slice(0, 2)).toEqual([1, ""]);
    expect(again[2]).toContain("decided already");
  },
  30_000,
);

test("C-13 hn approve and hn reject take exactly one id", async () => {
  const dir = fs.mkdtempSync(join(tmpdir(), "hn-appr-"));
  cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
  const wrong = [[], [UNKNOWN, UNKNOWN], ["all"], ["*"], ["--all"], [UNKNOWN.slice(1)]];
  for (const verb of ["approve", "reject"]) {
    for (const ids of wrong) {
      const [code, out, err] = await hn([verb, ...ids], dir).all();
      expect([verb, ids, code, out]).toEqual([verb, ids, 2, ""]);
      expect(err).toContain("hn approve");
    }
  }
  const [code, , err] = await hn(["approvals", "all"], dir).all();
  expect(code).toBe(2);
  expect(err).toContain("hn approvals");
}, 30_000);

test.skipIf(WIN)(
  "C-13 a usage error of hn approve decides nothing",
  async () => {
    const node = await running();
    const first = await node.me.pause();
    const second = await node.me.pause("And once more.");
    for (const ids of [[first.id, second.id], ["all"], ["*"], []]) {
      expect(await hn(["approve", ...ids], node.dataDir).done).toBe(2);
    }
    expect((await node.me.approvals()).items.map((a) => a.id)).toEqual([first.id, second.id]);
  },
  30_000,
);

test("hn approve and hn reject of an unknown id say that there is no such approval", async () => {
  const node = await running({ rule: false });
  for (const verb of ["approve", "reject"]) {
    const [code, out, err] = await hn([verb, UNKNOWN], node.dataDir).all();
    expect([code, out]).toEqual([1, ""]);
    expect(err).toContain("no such approval");
  }
}, 30_000);

test.skipIf(WIN)(
  "hn approve says that another question is open",
  async () => {
    const node = await running({ script: { silent: "hang" } });
    const { id } = await node.me.pause();
    await node.me.start("hang");
    const [code, out, err] = await hn(["approve", id], node.dataDir).all();
    expect([code, out]).toEqual([1, ""]);
    expect(err).toContain("another question");
  },
  30_000,
);

test.skipIf(WIN)(
  "hn approve says why no agent can start, and that the decision is kept",
  async () => {
    const node = await running();
    const { id } = await node.me.pause();
    node.state.isBroken = true;
    const [code, out, err] = await hn(["approve", id], node.dataDir).all();
    expect([code, out]).toEqual([1, ""]);
    expect(err).toContain("launcher.refused");
    expect(err).toContain("Your decision is kept");
  },
  30_000,
);

test("hn memory says that there are no notes", async () => {
  const node = await running({ rule: false });
  expect(await hn(["memory"], node.dataDir).all()).toEqual([0, "There are no notes.", ""]);
}, 30_000);

test("C-19 hn memory lists each note with state, owner and class, and indents its text", async () => {
  const fake = `${UNKNOWN}  active  global  shareable`;
  const node = await withNotes([
    [`first line\n${fake}`, "user", "pseudonymizable"],
    ["Seen by the agent.", "agent", "local_only"],
    ["a\u001b[31m\u0007\u009b\u202e\u200b\u2028b", "candidate"],
  ]);
  const [code, out] = await hn(["memory"], node.dataDir).all();
  expect(out.match(HIDDEN)).toBeNull();
  const shown = node.planted.map(({ id, state, owner, dataClass, text }) => {
    const body = text.replace(HIDDEN, escaped).replace(/^/gm, "    ");
    return `${id}  ${state}  ${owner ?? "global"}  ${dataClass}\n${body}`;
  });
  expect([code, lowerEscapes(out)]).toEqual([0, shown.join("\n")]);
}, 30_000);

test("hn memory lists every note, more than one page of them", async () => {
  const plants = Array.from({ length: 53 }, (_, i): Plant => [`Synthetic note ${i}`, "user"]);
  const node = await withNotes(plants);
  const [code, out] = await hn(["memory"], node.dataDir).all();
  const ids = out.split("\n").flatMap((line) => (line.startsWith(" ") ? [] : line.split("  ", 1)));
  expect([code, ids]).toEqual([0, node.planted.map((n) => n.id)]);
}, 30_000);

test("C-19 hn memory promote and discard change one note by its id", async () => {
  const node = await withNotes([["Proposed for everyone.", "candidate"]]);
  const id = node.planted[0]?.id as string;
  const run = (...args: string[]) => hn(["memory", ...args], node.dataDir).all();
  expect(await run("promote", id)).toEqual([0, "Promoted.", ""]);
  expect((await node.me.notes()).items).toMatchObject([{ id, state: "active" }]);
  expect(await run("discard", id)).toEqual([0, "Discarded.", ""]);
  expect((await node.me.notes()).items).toEqual([]);
  for (const verb of ["promote", "discard"]) {
    const [code, out, err] = await run(verb, id);
    expect([code, out]).toEqual([1, ""]);
    expect(err).toContain("no such note");
  }
}, 30_000);

test("C-19 hn memory with wrong arguments is a usage error", async () => {
  const dir = fs.mkdtempSync(join(tmpdir(), "hn-appr-"));
  cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
  const wrong = [
    ["list"],
    ["promote"],
    ["discard"],
    ["promote", UNKNOWN, UNKNOWN],
    ["discard", "all"],
    ["promote", "*"],
    ["delete", UNKNOWN],
  ];
  for (const args of wrong) {
    const [code, out, err] = await hn(["memory", ...args], dir).all();
    expect([args, code, out]).toEqual([args, 2, ""]);
    expect(err).toContain("hn memory");
  }
}, 30_000);

test("without a running hostd, the approval and memory commands say how to start it", async () => {
  const dir = fs.mkdtempSync(join(tmpdir(), "hn-appr-"));
  cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
  const commands = [
    ["approvals"],
    ["approve", UNKNOWN],
    ["reject", UNKNOWN],
    ["memory"],
    ["memory", "promote", UNKNOWN],
    ["memory", "discard", UNKNOWN],
  ];
  for (const args of commands) {
    const [code, out, err] = await hn(args, dir).all();
    expect([args, code, out]).toEqual([args, 1, ""]);
    expect(err).toContain("transport.not_running");
  }
}, 30_000);

test.skipIf(WIN)(
  "C-26 hostd logs neither the arguments of a call nor the text of a note",
  async () => {
    const memory = { action: "write", text: `${CANARY}.note`, global: true };
    const node = await running({ script: { memory } });
    const { run, id } = await node.me.pause();
    expect(await hn(["approvals"], node.dataDir).done).toBe(0);
    expect(await hn(["approve", id], node.dataDir).done).toBe(0);
    expect(await node.me.endOf(run)).toEqual(completed);
    const note = (await node.me.notes()).items[0]?.id as string;
    expect(await hn(["memory"], node.dataDir).done).toBe(0);
    expect(await hn(["memory", "promote", note], node.dataDir).done).toBe(0);
    expect(await hn(["memory", "discard", note], node.dataDir).done).toBe(0);
    await node.stop();
    expect(node.said.join("\n")).not.toContain(CANARY);
  },
  30_000,
);

// Regressions of the security review.

/** hostd without its endpoint, on the data directory of `box`. */
async function direct(box: Awaited<ReturnType<typeof machine>>) {
  const node = await openNode({
    dataDir: box.dataDir,
    log: createLogger({ sink: () => {}, now: () => 0 }),
    keys: { newKey: "file", credentials: [] },
    llamaServerPort: box.llm.port,
    launch: box.launch,
  });
  cleanups.push(() => node.close());
  return node;
}

test.skipIf(WIN)(
  "C-07 an agentd that dies as soon as it starts is refused agents_unavailable, not stopping",
  async () => {
    const node = await running({ rule: false });
    node.state.isDying = true;
    expect(await node.me.ask("hello")).toEqual(refused("agents_unavailable", "dispatch.closed"));
  },
  15_000,
);

test.skipIf(WIN)(
  "C-07 node.ask rejects with dispatch.closed when agentd dies as soon as it starts",
  async () => {
    const box = await machine({ rule: false });
    const node = await direct(box);
    box.state.isDying = true;
    const got = await node.ask("hello", { typed: true }).then(
      (answer) => ({ resolved: answer }),
      (error: { code?: string }) => ({ rejected: error.code }),
    );
    expect(got).toEqual({ rejected: "dispatch.closed" });
  },
  15_000,
);

/** A decision whose launch is held, and the same one again from a second connection. */
async function decidedTwice() {
  const node = await running();
  const { run, id } = await node.me.pause();
  const other = await client(node.dataDir);
  const before = node.state.launched;
  const release = node.hold();
  const first = node.me.decide(id);
  await until(() => node.state.launched > before);
  const second = other.decide(id);
  // hostd reads a connection in order, so it has the second decision once this is answered.
  await other.approvals();
  return { node, run, other, before, release, answers: Promise.all([first, second]) };
}

test.skipIf(WIN)(
  "C-13 the same decision again during a held launch is refused too when every launch fails",
  async () => {
    const { node, before, release, answers } = await decidedTwice();
    node.state.isBroken = true;
    release();
    const unavailable = refused("agents_unavailable", "launcher.refused");
    expect(await answers).toEqual([unavailable, unavailable]);
    expect(node.state.launched).toBe(before + 3);
  },
  15_000,
);

test.skipIf(WIN)(
  "C-13 the same decision again during a held launch: both are started and hear the end",
  async () => {
    const { node, run, other, before, release, answers } = await decidedTwice();
    release();
    const started = { status: "started", run_id: run } as const;
    expect(await answers).toEqual([started, started]);
    expect(await node.me.endOf(run)).toEqual(completed);
    expect(await other.endOf(run)).toEqual(completed);
    expect(node.state.launched).toBe(before + 1);
  },
  15_000,
);

test.skipIf(WIN)(
  "C-13 stopping hostd during the launch of a decision ends no run, and the decision is delivered later",
  async () => {
    const node = await running();
    const { run, id } = await node.me.pause();
    const other = await client(node.dataDir);
    const before = node.state.launched;
    const release = node.hold();
    const decision = other.decide(id).catch((error: { code?: string }) => error.code);
    await until(() => node.state.launched > before);
    // It aborts at once, and then waits for the launch.
    const stopped = node.stop();
    release();
    await stopped;
    await Promise.all([node.me.closed, other.closed]);
    expect([node.me.endsOf(run), other.endsOf(run)]).toEqual([[], []]);
    expect([refused("stopping") as unknown, "transport.closed"]).toContainEqual(await decision);
    await node.start();
    const me = await client(node.dataDir);
    const note = await until(async () => (await me.notes()).items.at(0));
    expect(note.text).toBe(NOTE);
  },
  15_000,
);

test.skipIf(WIN)(
  "C-13 a decision before the pause, with no agent to go on, leaves the run paused with that approval",
  async () => {
    const box = await machine();
    const node = await direct(box);
    const asker: Answer[] = [];
    const decider: Answer[] = [];
    let approvalId = "";
    let decision: Promise<unknown> | undefined;
    const append = node.log.append.bind(node.log);
    node.log.append = (events) => {
      const count = append(events);
      const asked = events.find((e) => e.kind === "approval.requested");
      // Before agentd has even heard of the approval, so before its pause.
      if (asked && !approvalId) {
        approvalId = asked.entity_ref.id;
        queueMicrotask(() => {
          box.state.isBroken = true;
          const watcher = { onAnswer: (a: Answer) => void decider.push(a) };
          decision = node.decide(approvalId, "approved", watcher).catch((error) => error);
        });
      }
      return count;
    };
    const onAnswer = (a: Answer) => void asker.push(a);
    node.ask("Remember my gym time.", { typed: true, onAnswer }).catch(() => {});
    await until(() => asker.length > 0);
    const paused: Answer = { outcome: "paused", approvals: [approvalId] };
    expect([asker, decider]).toEqual([[paused], [paused]]);
    expect(box.state.launched).toBe(4);
    const run = await decision;
    box.state.isBroken = false;
    expect(await node.decide(approvalId, "approved")).toBe(run as string);
    await until(() => asker.length > 1);
    expect(asker).toEqual([paused, completed]);
  },
  15_000,
);

test.skipIf(WIN)(
  "C-19 the reason of a call of a run that has read untrusted text says so",
  async () => {
    // The candidate note that the first call reads is text that the user did not write.
    const script = { memory: [{ action: "view" }, ARGS] };
    const box = await machine({ script });
    await prepare(box.dataDir, ({ memory }) => {
      const run = { id: newId(), agent: "coordinator", untrusted: true, mark: "shareable" };
      memory.write(run as RunRecord, { text: "Proposed for everyone.", global: true });
    });
    await box.start();
    const me = await client(box.dataDir);
    const sentence = "The run has read text that you did not write.";
    const { run, id } = await me.pause();
    const [before] = (await me.approvals()).items;
    expect(before?.reason).not.toContain(sentence);
    expect(await me.decide(id)).toEqual({ status: "started", run_id: run });
    const after = await until(async () => (await me.approvals()).items.at(0));
    expect(after.args).toEqual(ARGS);
    expect(after.reason).toContain(sentence);
  },
  15_000,
);

test("C-19 memory.promote with the most active notes there can be says that there are too many", async () => {
  const node = await withNotes([
    [Array.from({ length: 200 }, () => "x").join("\n"), "user"],
    ["Proposed for everyone.", "candidate"],
  ]);
  const id = node.planted.find((n) => n.state === "candidate")?.id as string;
  const answer = await node.me.request("memory.promote", { id }).catch((e) => e.code);
  expect(answer).toEqual(refused("not_pending", "memory.full"));
  const [code, out, err] = await hn(["memory", "promote", id], node.dataDir).all();
  expect([code, out]).toEqual([1, ""]);
  expect(err).toContain("too many active notes");
  expect((await node.me.notes()).items.map((n) => n.state)).toEqual(["active", "candidate"]);
}, 15_000);

/** No-break, em and ideographic space, and the empty braille pattern. */
const SPACES = "a\u00a0b\u2003c\u3000d\u2800e";
const SHOWN_SPACES = "a\\u00a0b\\u2003c\\u3000d\\u2800e";

test.skipIf(WIN)(
  "C-13 hn approvals shows hidden spaces in an argument as escapes",
  async () => {
    const node = await running({ script: { memory: { action: "write", text: SPACES } } });
    await node.me.pause();
    const [code, out] = await hn(["approvals"], node.dataDir).all();
    expect(code).toBe(0);
    expect(lowerEscapes(out)).toContain(`"text": "${SHOWN_SPACES}"`);
  },
  15_000,
);

test("C-19 hn memory shows hidden spaces in a note as escapes", async () => {
  const node = await withNotes([[SPACES, "user"]]);
  const [code, out] = await hn(["memory"], node.dataDir).all();
  expect(code).toBe(0);
  expect(lowerEscapes(out)).toContain(`\n    ${SHOWN_SPACES}`);
}, 15_000);

test.skipIf(WIN)(
  "C-13 cancelling a run whose subagent waits ends it, closes the approval and frees hostd",
  async () => {
    const node = await running({ script: { delegate: BRIEF } });
    const { run, id } = await node.me.pause();
    expect(await node.me.request("run.cancel", { run_id: run })).toEqual({ status: "ack" });
    expect(await node.me.endOf(run)).toEqual({ outcome: "cancelled" });
    expect((await node.me.approvals()).items).toEqual([]);
    expect(await node.me.decide(id)).toEqual(refused("not_pending"));
    const next = await node.me.pause("And once more.");
    expect(next.id).not.toBe(id);
  },
  15_000,
);

test.skipIf(WIN)(
  "C-13 cancelling a run between two agentds ends it, so its approved call never runs",
  async () => {
    const box = await machine();
    const node = await direct(box);
    const heard: Answer[] = [];
    let release = () => {};
    let decision: Promise<string> | undefined;
    const append = node.log.append.bind(node.log);
    node.log.append = (events) => {
      const count = append(events);
      const asked = events.find((e) => e.kind === "approval.requested");
      if (asked) {
        // Before the pause, so hostd starts the next agentd by itself. That one is held.
        queueMicrotask(() => {
          release = box.hold();
          decision = node.decide(asked.entity_ref.id, "approved");
        });
      }
      return count;
    };
    const onAnswer = (a: Answer) => void heard.push(a);
    const answer = node.ask("Remember my gym time.", { typed: true, onAnswer });
    await until(() => box.state.launched > 1);
    const run = (await decision) as string;
    expect(node.cancel(run)).toBe(true);
    release();
    expect(await answer).toEqual({ outcome: "cancelled" });
    expect(heard).toEqual([{ outcome: "cancelled" }]);
    expect([node.pending(), node.sessions.waiting(), node.memory.list()]).toEqual([[], [], []]);
  },
  15_000,
);

// Proposals (ADR-0051).

/** A model that makes these `propose` calls, one after the other, and then answers. */
async function proposer(calls: object[]) {
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    const { messages } = JSON.parse(Buffer.concat(chunks).toString()) as {
      messages: { role: string }[];
    };
    const n = messages.filter((m) => m.role === "tool").length;
    const made = { name: "propose", arguments: JSON.stringify(calls[n]) };
    const tool_calls = [{ id: `call_${n + 1}`, type: "function", function: made }];
    const message = calls[n]
      ? { role: "assistant", content: null, tool_calls }
      : { role: "assistant", content: "Noted." };
    const choices = [{ index: 0, message, finish_reason: calls[n] ? "tool_calls" : "stop" }];
    const usage = { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 };
    res.writeHead(200, { "content-type": "application/json" });
    const head = { id: "chatcmpl-1", object: "chat.completion", created: 0 };
    res.end(JSON.stringify({ ...head, model: "local:example-text", choices, usage }));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as { port: number };
  const stop = async () => {
    server.closeAllConnections();
    server.close();
  };
  return { port, stop };
}

const TASK = "01JD0000000000000000000001";
const oneChange = (change: object) => ({
  summary: "Synthetic suggestion.",
  changes: [{ ...change, reason: "You asked for it.", based_on: [] }],
});
const MONEY = oneChange({
  op: "create",
  type: "transaction",
  fields: {
    kind: "transaction",
    merchant: CANARY,
    amount: "-12.50",
    currency: "EUR",
    start: "2026-03-02T09:00:00+01:00",
  },
});
const RENAME = oneChange({
  op: "update",
  type: "task",
  id: TASK,
  fields: { title: "Synthetic new title" },
});

test.skipIf(WIN)(
  "C-13 hn approvals shows a Proposal in plain words, hn approve writes it, money never shows",
  async () => {
    const box = await machine({ rule: false, serve: () => proposer([MONEY, RENAME]) });
    await prepare(box.dataDir, ({ store, log }) => {
      log.append([
        {
          id: newId(),
          clock: { physical: clock.now(), logical: 0, node: "node-test" },
          source: "test",
          kind: "task.created",
          entity_ref: { type: "task", id: TASK },
          payload: { kind: "task", title: "Synthetic old title", status: "todo" },
          provenance: { source: "testkit" },
          trust: "user",
          data_class: "pseudonymizable",
        },
      ]);
      // The shipped main agent does not list `propose` yet. installPack undoes a newer version, so the test edits
      // the stored definition and leaves its hash, by which installPack knows it.
      store.run(
        "UPDATE registry_object SET object = json_set(object, '$.body.tools', json(?)) WHERE kind = 'agent' AND id = 'coordinator'",
        JSON.stringify(["memory", "run_subagent", "propose"]),
      );
    });
    const stop = await box.start();
    const me = await client(box.dataDir);
    const run = await me.start("Rename my synthetic task.");
    const paused = await until(() =>
      me.events.find((e) => e.method === "run.paused" || e.method === "run.ended"),
    );
    expect(paused.method).toBe("run.paused");

    const { items } = await me.approvals();
    expect(items).toMatchObject([
      {
        run_id: run,
        tool: "propose",
        risk: "reversible",
        args: {
          ...RENAME,
          records: { [TASK]: { type: "task", old: { title: '"Synthetic old title"' } } },
        },
      },
    ]);
    const [code, out] = await hn(["approvals"], box.dataDir).all();
    expect(code).toBe(0);
    expect(out).toMatch(/was "Synthetic old title".*becomes "Synthetic new title"/);
    expect(out).toContain('"You asked for it."');
    expect(out).not.toContain('"changes"');
    expect(out).not.toContain(CANARY);

    // Also after a restart.
    await stop();
    const again = await box.start();
    const approved = await hn(["approve", items[0]?.id as string], box.dataDir).all();
    expect(approved.slice(0, 2)).toEqual([0, "Noted."]);
    await again();
    await prepare(box.dataDir, ({ store }) => {
      const rows = store.all("SELECT body FROM entity WHERE body IS NOT NULL");
      expect(rows.map((r) => JSON.parse(String(r.body)))).toMatchObject([
        { id: TASK, title: "Synthetic new title" },
      ]);
    });
  },
  30_000,
);
