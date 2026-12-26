// hn ask and hn replay end to end, without a jail: the real agentd source and a scripted stand-in for llama-server.
import { afterEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLogger, redact } from "@hn/log";
import type { LogEvent } from "@hn/spec-schema";
import {
  createRng,
  FakeClock,
  launchUnjailed,
  localRouting,
  type ModelScript,
  serveModel,
  ulid,
} from "@hn/testkit";
import { Vault } from "../vault/index";
import { runCli } from "./index";
import { type HostNode, openLog, openNode } from "./node";

const MAIN = join(import.meta.dir, "../../../agentd/src/main.ts");
const TEXT = "gym is at 15:30 on weekdays";
const CANARY = "zzcanaryqqqqqqqq";
const dirs: string[] = [];
const children: { stop(): Promise<void> }[] = [];
const nodes: HostNode[] = [];
const models: { stop(): Promise<void> }[] = [];
afterEach(async () => {
  for (const child of children.splice(0)) await child.stop();
  for (const model of models.splice(0)) await model.stop();
  for (const node of nodes.splice(0)) await node.close().catch(() => {});
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

let launched = 0;
const launch = async () => {
  launched++;
  const child = await launchUnjailed(MAIN);
  children.push(child);
  return child;
};
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function model(script?: ModelScript) {
  const server = await serveModel(script);
  models.push(server);
  return server;
}
/** A data directory, with an active routing unless told otherwise. */
function dataDir(routing = true): string {
  const dir = fs.mkdtempSync(join(tmpdir(), "hn-cli-"));
  dirs.push(dir);
  if (routing) fs.writeFileSync(join(dir, "model-routing.json"), JSON.stringify(localRouting()));
  return dir;
}
async function open(dir: string, port?: number, credentials: string[] = []) {
  const lines: Record<string, unknown>[] = [];
  const log = createLogger({ sink: (l) => void lines.push(JSON.parse(l)), now: () => 0 });
  const keys = { newKey: "file" as const, credentials };
  const local = port === undefined ? {} : { llamaServerPort: port };
  const node = await openNode({ dataDir: dir, log, keys, launch, ...local });
  nodes.push(node);
  return { node, lines };
}
async function cli(args: string[], dir: string, port?: number, stop?: AbortSignal) {
  const out: string[] = [];
  const err: string[] = [];
  const env = {
    HN_DATA_DIR: dir,
    HN_NODE_KEY_PLACE: "file",
    ...(port !== undefined && { HN_LLAMA_PORT: String(port) }),
  };
  const code = await runCli(args, {
    env,
    out: (line) => void out.push(line),
    err: (line) => void err.push(line),
    stop: stop ?? new AbortController().signal,
    launch,
  });
  return { code, out: out.join("\n"), err: err.join("\n") };
}
/**
 * Windows gives a child no socket as descriptor 4, so until its launcher comes (P2) agentd refuses there and no question
 * gets an answer. The tests that ask one then check that it is refused and that no model hears of it.
 */
const WIN = process.platform === "win32";
async function expectRefused(node: HostNode, llm: { requests: unknown[] }) {
  await expect(node.ask(TEXT, { typed: true })).rejects.toMatchObject({ code: "dispatch.closed" });
  expect(llm.requests).toEqual([]);
}
const events = ({ store }: HostNode): LogEvent[] =>
  store.all("SELECT body FROM event ORDER BY seq").map((r) => JSON.parse(String(r.body)));
const textOf = (content: unknown): string =>
  Array.isArray(content) ? content.map((p) => p.text).join("") : String(content);

describe("ask", () => {
  test("C-19 runs the core pack's main agent, which writes memory and answers", async () => {
    const llm = await model();
    const dir = join(dataDir(false), "node");
    fs.mkdirSync(dir);
    fs.writeFileSync(join(dir, "model-routing.json"), JSON.stringify(localRouting()));
    const { node } = await open(dir, llm.port);
    if (WIN) {
      await expectRefused(node, llm);
      expect(node.memory.list()).toEqual([]);
      return;
    }
    expect(await node.ask(TEXT, { typed: true })).toEqual({ outcome: "completed", text: "Noted." });
    expect(node.memory.list()).toMatchObject([
      { owner: "coordinator", state: "active", text: TEXT, dataClass: "pseudonymizable" },
    ]);
    const started = events(node).find((e) => e.kind === "run.started");
    expect(started?.payload.record).toMatchObject({ agent: "coordinator", untrusted: false });
    const [system, user] = llm.requests[0]?.messages ?? [];
    expect(textOf(system?.content)).toContain("You are the main agent of a personal node.");
    expect([user?.role, textOf(user?.content)]).toEqual(["user", TEXT]);
    expect(llm.requests).toHaveLength(2);
  }, 30_000);

  test("hn ask prints the answer without control characters", async () => {
    const llm = await model({ answer: "hi\u001b[31m \u202ethere\u0007\n\tx" });
    const said = await cli(["ask", ...TEXT.split(" ")], dataDir(), llm.port);
    if (WIN) {
      expect([said.code, said.out]).toEqual([1, ""]);
      expect(said.err).toContain("dispatch.closed");
      return;
    }
    expect([said.code, said.out]).toEqual([0, "hi[31m there\n\tx"]);
    expect(textOf(llm.requests[0]?.messages[1]?.content)).toBe(TEXT);
  }, 30_000);

  test("a failed run exits with 1 and its code; without a routing nothing is launched", async () => {
    const dir = dataDir(); // no HN_LLAMA_PORT, so the model call fails
    const failed = await cli(["ask", TEXT], dir);
    expect([failed.code, failed.out]).toEqual([1, ""]);
    expect(failed.err).not.toBe("");

    const bare = dataDir(false);
    const { node } = await open(bare);
    const before = launched;
    await expect(node.ask(TEXT, { typed: true })).rejects.toMatchObject({ code: "cli.no_routing" });
    await node.close();
    const said = await cli(["ask", TEXT], bare);
    expect(said.code).toBe(1);
    expect(said.err).toContain("cli.no_routing");
    expect(launched).toBe(before);
  }, 30_000);
});

describe("the command line", () => {
  test("C-07 without a jail nothing is launched, and there is no answer", async () => {
    const llm = await model();
    const out: string[] = [];
    const err: string[] = [];
    const env = {
      HN_DATA_DIR: dataDir(),
      HN_NODE_KEY_PLACE: "file",
      HN_LLAMA_PORT: String(llm.port),
      HN_JAIL_BIN: "/nonexistent/hn-jail",
      HN_AGENTD_BIN: process.execPath,
    };
    const io = { env, out: (l: string) => void out.push(l), err: (l: string) => void err.push(l) };
    expect(await runCli(["ask", TEXT], { ...io, stop: new AbortController().signal })).toBe(1);
    expect(out).toEqual([]);
    expect(err.join("\n")).toContain("launcher.");
    expect(llm.requests).toEqual([]);
  }, 30_000);

  test("C-26 a system error is not printed, because it names a path", async () => {
    const file = join(dataDir(false), "zzcanaryqqqqqqqq");
    fs.writeFileSync(file, "");
    const said = await cli(["ask", TEXT], join(file, "node"));
    expect([said.code, said.out]).toEqual([1, ""]);
    expect(said.err).toBe("internal error");
  });

  test("replay prints the hash of the live state, twice the same", async () => {
    const llm = await model();
    const dir = dataDir();
    const { node } = await open(dir, llm.port);
    if (WIN) await expectRefused(node, llm);
    else await node.ask(TEXT, { typed: true });
    const live = node.log.stateHash();
    await node.close();
    expect(live).toMatch(/^[0-9a-f]{64}$/);
    for (let i = 0; i < 2; i++) {
      expect(await cli(["replay"], dir)).toMatchObject({ code: 0, out: live });
    }
  }, 30_000);

  test.each([[["ask"]], [["nonsense"]], [["replay", "now"]]])(
    "%j is a usage error",
    async (args) => {
      const said = await cli(args, dataDir());
      expect([said.code, said.out]).toEqual([2, ""]);
      expect(said.err).toMatch(/usage/i);
    },
  );

  test("without arguments it ticks at once and serves until stopped", async () => {
    const dir = dataDir();
    const { node } = await open(dir);
    const id = plant(node, "orphan");
    await node.close();
    const stop = new AbortController();
    const serving = cli([], dir, undefined, stop.signal);
    await sleep(1000);
    stop.abort();
    const said = await serving;
    expect(said.code).toBe(0);
    expect(said.err).toContain("scheduler.no_job");
    expect(said.err).toContain(id);
  }, 15_000);
});

const clock = new FakeClock();
const rng = createRng("cli");
/** A schedule that is long overdue. */
function plant(node: HostNode, name: string, timing: object = { every_minutes: 10080 }) {
  clock.advance(1000);
  const id = ulid(rng, clock);
  node.log.append([
    {
      id,
      clock: { physical: clock.now(), logical: 0, node: "node-test" },
      source: "test",
      kind: "schedule.set",
      entity_ref: { type: "schedule", id },
      payload: { name, timing: { ...timing }, next_at: 1000 },
      provenance: { source: "testkit" },
      trust: "system",
      data_class: "local_only",
    },
  ]);
  return id;
}

describe("openNode", () => {
  test("C-26 tick runs the due jobs, and one that fails does not stop the others", async () => {
    const { node, lines } = await open(dataDir());
    const bad = plant(node, "throws");
    const late = plant(node, "rejects");
    const none = plant(node, "constructor");
    const lost = plant(node, "lost", { daily_at: "06:00", time_zone: "Nowhere/Atlantis" });
    plant(node, "good");
    const ran: string[] = [];
    await node.tick({
      throws: () => {
        throw new Error(CANARY);
      },
      rejects: async () => Promise.reject(new Error(CANARY)),
      good: (firing) => void ran.push(firing.name),
    });
    expect(ran).toEqual(["good"]);
    const errors = lines.filter((l) => l.level === "error").map((l) => [l.event, l.schedule_id]);
    expect(errors.sort()).toEqual(
      [
        ["scheduler.job_failed", bad],
        ["scheduler.job_failed", late],
        ["scheduler.no_job", none],
        ["scheduler.unusable", lost],
      ].sort(),
    );
    expect(JSON.stringify(lines)).not.toContain(CANARY);
    await node.tick();
  });

  test("C-26 log canary never appears in output", async () => {
    // Content in the shape of a code: the logger drops any other text by itself.
    const question = `${CANARY}.question`;
    const answer = `${CANARY}.answer`;
    const llm = await model({ answer });
    const { node, lines } = await open(dataDir(), llm.port);
    if (WIN) {
      await expect(node.ask(question, { typed: true })).rejects.toMatchObject({
        code: "dispatch.closed",
      });
      expect(lines).not.toEqual([]);
      expect(JSON.stringify(lines)).not.toContain(CANARY);
      return;
    }
    expect(await node.ask(question, { typed: true })).toEqual({
      outcome: "completed",
      text: answer,
    });
    node.store.run(
      `CREATE TRIGGER fault BEFORE INSERT ON egress_log BEGIN SELECT RAISE(ABORT, '${CANARY}.fault'); END`,
    );
    expect(await node.ask(question, { typed: true })).toMatchObject({ outcome: "failed" });
    expect(lines.filter((l) => l.event === "host.fault")).not.toEqual([]);
    expect(JSON.stringify(lines)).not.toContain(CANARY);
  }, 30_000);

  test.each(["not JSON", "a directory"])(
    "C-21 a model-providers.json that is %s is logged, and the local tier still answers",
    async (how) => {
      const llm = await model();
      const dir = dataDir();
      const file = join(dir, "model-providers.json");
      if (how === "a directory") fs.mkdirSync(file);
      else fs.writeFileSync(file, `{ ${CANARY}`);
      const { node, lines } = await open(dir, llm.port);
      const faults = lines.filter((l) => l.event === "host.fault");
      expect(faults).toMatchObject([{ level: "error", error_code: "egress.bad_providers" }]);
      expect(JSON.stringify(lines)).not.toContain(CANARY);
      if (WIN) await expectRefused(node, llm);
      else expect(await node.ask(TEXT, { typed: true })).toMatchObject({ outcome: "completed" });
    },
    30_000,
  );

  test("C-03 a cloud call goes to the address in model-providers.json, with a key from the vault", async () => {
    const dir = dataDir(false);
    const routing = localRouting();
    const main = routing.jobs.main_agent;
    if (main) main.tier = "small";
    routing.maxWeeklyBudget = 20;
    fs.writeFileSync(join(dir, "model-routing.json"), JSON.stringify(routing));
    // Names under .invalid never lead anywhere, so nothing leaves this machine.
    const cloud = { url: "https://cloud.invalid/v1", secretRef: "provider/cloud" };
    const providers = { [routing.tiers.small.provider]: cloud };
    fs.writeFileSync(join(dir, "model-providers.json"), JSON.stringify(providers));
    const hosts = ({ store }: HostNode) =>
      store.all("SELECT host FROM egress_log").map((r) => r.host);

    const { node } = await open(dir);
    if (WIN) {
      await expect(node.ask(TEXT, { typed: true })).rejects.toMatchObject({
        code: "dispatch.closed",
      });
      return;
    }
    expect((await node.ask(TEXT, { typed: true })).outcome).toBe("failed");
    expect(hosts(node)).toEqual([]); // no key yet
    await node.close();

    const log = createLogger({ sink: () => {}, now: () => 0 });
    const base = await openLog({ dataDir: dir, log, keys: { newKey: "file", credentials: [] } });
    (await Vault.open(base.store, base.keys)).set("provider/cloud", redact("synthetic-key"));
    base.close();
    const again = await open(dir);
    expect((await again.node.ask(TEXT, { typed: true })).outcome).toBe("failed");
    expect(hosts(again.node)).toContain("cloud.invalid:443");
  }, 30_000);

  test("warns at every start that the key is in a file, and not for a credential", async () => {
    const warned = ({ lines }: { lines: Record<string, unknown>[] }) =>
      lines.filter((l) => l.level === "warn" && l.event === "vault.key_in_file").length;
    const dir = join(dataDir(false), "node");
    for (let i = 0; i < 2; i++) {
      const opened = await open(dir);
      expect(warned(opened)).toBe(1);
      await opened.node.close();
    }
    if (!WIN) expect(fs.statSync(dir).mode & 0o777).toBe(0o700); // Windows has no POSIX modes.
    const credential = join(dataDir(false), "key");
    fs.writeFileSync(credential, "07".repeat(32), { mode: 0o600 });
    expect(warned(await open(dataDir(false), undefined, [credential]))).toBe(0);
  });

  test("C-01 a second open of the same directory is refused", async () => {
    const dir = dataDir();
    await open(dir);
    await expect(open(dir)).rejects.toMatchObject({ code: "cli.node_in_use" });
  }, 15_000);

  test("C-11 ends a run of a crashed hostd at the next open, before anything launches", async () => {
    const llm = await model({ silent: true });
    const dir = dataDir();
    const { node } = await open(dir, llm.port);
    if (WIN) {
      await expectRefused(node, llm);
      return;
    }
    const pending = node.ask(TEXT, { typed: true });
    while (llm.requests.length === 0) await sleep(10);
    // What the disk holds while the run is running.
    const copy = dataDir();
    for (const file of ["node.db", "node.db-wal", "node.db.key"]) {
      if (fs.existsSync(join(dir, file))) fs.copyFileSync(join(dir, file), join(copy, file));
    }
    await llm.stop();
    expect((await pending).outcome).toBe("failed");
    const before = launched;
    const again = await open(copy);
    const ends = events(again.node).filter((e) => e.kind === "run.ended");
    expect(ends.map((e) => e.payload.by)).toEqual(["restart"]);
    expect(launched).toBe(before);
  }, 30_000);
});
