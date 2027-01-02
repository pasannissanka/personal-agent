// The M1 demo and the exit test of step A2: the shipped hostd, agentd and engined under the real hn-jail. Like the
// boundary suite it runs only where HN_JAIL_BIN names the binary, and then needs HN_TEST_CGROUP, and engined beside the
// jail. The model is a scripted stand-in for llama-server.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  type ChatRequest,
  compileProbe,
  localRouting,
  type ModelScript,
  probeBoundary,
  probeOver,
  type RunProbe,
  runProgram,
  serveModel,
} from "@hn/testkit";
import { launch } from "../launcher";
import { connectLocal } from "../transport/index";

const jail = process.env.HN_JAIL_BIN ?? "";
const cgroup = process.env.HN_TEST_CGROUP ?? "";
const say = (step: string) => console.log(`\n[demo] ${step}`);

/** What the model says next in a run: a tool call or its last answer, given what its tools have returned so far. */
type Script = (request: {
  system: string;
  asked: string;
  results: string[];
}) => ReturnType<NonNullable<ModelScript["next"]>>;

function textsOf({ messages }: ChatRequest, role: string): string[] {
  const own = messages.filter((m) => m.role === role).map(({ content }) => content ?? "");
  return own.map((c) => (typeof c === "string" ? c : c.map(({ text }) => text ?? "").join("")));
}

/** The package's own `bun build`, so that the flags under test are the shipped ones. */
async function build(app: string, outfile: string) {
  const cwd = join(import.meta.dir, "../../..", app);
  const { scripts } = JSON.parse(fs.readFileSync(join(cwd, "package.json"), "utf8"));
  const steps = String(scripts.build).split(" && ");
  const command = steps.find((step) => step.startsWith("bun build")) ?? "";
  const [bun, ...flags] = command.split(" ");
  flags[flags.indexOf("--outfile") + 1] = outfile;
  expect(bun).toBe("bun");
  expect((await runProgram(process.execPath, flags, { cwd })).code).toBe(0);
}

/** Windows can hold a program for a moment after it has ended, and then does not delete its folder. */
async function removeSoon(dir: string): Promise<void> {
  for (let tries = 1; ; tries++) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
      return;
    } catch (error) {
      if ((error as { code?: string }).code !== "EBUSY" || tries >= 50) throw error;
      await new Promise((done) => setTimeout(done, 100));
    }
  }
}

test("C-07 the shipped hostd takes no settings from the folder it is started in", async () => {
  const root = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), "hn-env-")));
  try {
    await build("host", join(root, "hostd"));
    // Without the flags of the build, Bun reads both files. The first could name another program as the jail.
    fs.writeFileSync(join(root, ".env"), `HN_DATA_DIR=${root}\n`);
    fs.writeFileSync(join(root, "bunfig.toml"), 'preload = ["./missing.ts"]\n');
    fs.writeFileSync(join(root, "node.db"), "");
    const home = join(root, "home");
    // Windows takes the home folder from USERPROFILE, and a child gets the real one when none is set. hostd would open
    // the user's own ~/.homenode. HN_DATA_DIR must stay unset: it would win over the .env file.
    const env = { HOME: home, USERPROFILE: home, HN_NODE_KEY_PLACE: "file" };
    const { code, err } = await runProgram(join(root, "hostd"), ["replay"], { cwd: root, env });
    expect([code, err]).toEqual([1, expect.stringContaining("cli.no_node")]);
  } finally {
    await removeSoon(root);
  }
}, 60_000);

describe.skipIf(!jail)("in the real jail", () => {
  let root = "";
  let llm: Awaited<ReturnType<typeof serveModel>>;

  beforeAll(async () => {
    if (!cgroup) throw new Error("HN_TEST_CGROUP must name an empty cgroup v2 directory");
    fs.writeFileSync(join(cgroup, "cgroup.subtree_control"), "+memory +pids +cpu");
    root = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), "hn-demo-")));
    for (const dir of ["home", "data", "plans"]) fs.mkdirSync(join(root, dir), { mode: 0o700 });
    for (const dir of ["data", "plans"]) {
      fs.writeFileSync(join(root, dir, "model-routing.json"), JSON.stringify(localRouting()));
    }
    await build("host", join(root, "hostd"));
    await build("agentd", join(root, "agentd"));
    // A built hostd starts only the programs beside it.
    fs.copyFileSync(jail, join(root, "hn-jail"));
    fs.copyFileSync(join(dirname(jail), "engined"), join(root, "engined"));
    compileProbe(join(root, "probe"));
    llm = await serveModel();
  }, 120_000);
  afterAll(async () => {
    await llm?.stop();
    fs.rmSync(root, { recursive: true, force: true });
  });

  /** The commands of a node with its own data. `yes` answers the question that a command asks. */
  function nodeOf(data: string, port: number) {
    const dataDir = join(root, data);
    const env = {
      HOME: join(root, "home"),
      PATH: process.env.PATH ?? "",
      HN_DATA_DIR: dataDir,
      HN_NODE_KEY_PLACE: "file",
      HN_LLAMA_PORT: String(port),
      HN_CGROUP: cgroup,
    };
    const run = async (file: string, args: string[]) => {
      const { code, out, err } = await runProgram(file, args, { env });
      console.log(out + err);
      return { code, out: out.trim(), err };
    };
    const hostd = (...args: string[]) => {
      console.log(`$ hostd ${args.join(" ")}`);
      return run(join(root, "hostd"), args);
    };
    const yes = (...args: string[]) => {
      console.log(`$ echo yes | hostd ${args.join(" ")}`);
      return run("/bin/sh", ["-c", 'echo yes | "$0" "$@"', join(root, "hostd"), ...args]);
    };
    /** Runs hostd while `work` does. */
    const serving = async (work: () => Promise<void>) => {
      let isOver = false;
      const served = hostd().finally(() => {
        isOver = true;
      });
      const stopHostd = async () => {
        const client = await connectLocal({ dataDir });
        await client.request("stop", {});
        client.close();
      };
      try {
        let status = await hostd("status");
        for (let i = 0; status.code !== 0 && !isOver && i < 100; i++) {
          await new Promise((done) => setTimeout(done, 100));
          status = await hostd("status");
        }
        expect(status.code).toBe(0);
        expect(status.out).toContain("agents: can start here");
        await work();
      } finally {
        // Also after a failure, so that no hostd stays behind.
        if (!isOver) await stopHostd().catch(() => {});
      }
      expect((await served).code).toBe(0);
    };
    return { hostd, yes, serving };
  }

  test("C-01 ask, replay, and an agentd that cannot open the database", async () => {
    say("1. ask: hostd runs, and its jailed agentd writes a memory entry and answers");
    const { hostd, serving } = nodeOf("data", llm.port);
    await serving(async () => {
      for (let i = 0; i < 2; i++) {
        const asked = await hostd("ask", ..."gym is at 15:30 on weekdays".split(" "));
        expect(asked).toMatchObject({ code: 0, out: "Noted." });
      }
    });

    say("2. replay: the log alone gives the same state, twice");
    const [first, second] = [await hostd("replay"), await hostd("replay")];
    expect(first.code).toBe(0);
    expect(first.out).toMatch(/^[0-9a-f]{64}$/);
    expect(second).toMatchObject({ code: 0, out: first.out });

    say("3. the jail: a child in agentd's place tries to open the database and its key");
    const dataDir = join(root, "data");
    const targets = ["node.db", "node.db.key"].map((name) => ({
      name,
      kind: "read" as const,
      path: join(dataDir, name),
    }));
    const probe = join(root, "probe");
    const control: RunProbe = async (args) => (await runProgram(probe, args)).out;
    const jailed: RunProbe = async (args) => {
      const options = { kind: "agentd" as const, exe: probe, jail, dataDir, cgroup };
      const child = await launch({ ...options, timeoutMs: 20_000 });
      try {
        return await probeOver(child, args);
      } finally {
        await child.stop();
      }
    };
    const rows = await probeBoundary({ control, jailed, targets, root });
    const ours = rows.filter((row) => targets.some((t) => t.name === row.name));
    console.table(ours);
    expect(ours.map((r) => [r.name, r.control, r.verdict])).toEqual(
      targets.map((t) => [t.name, "reached", "blocked"]),
    );
  }, 120_000);

  test("C-06 C-13 step A2: a day planner plans a day, and the user approves the blocks", async () => {
    const at = (time: string) => `2026-03-02T${time}:00+01:00`;
    const TITLES = ["Synthetic errand", "Synthetic workout"];
    const day = { start: at("08:00"), end: at("18:00") };
    /** The ids of all records in a result. */
    const idsIn = (result = "") =>
      [...result.matchAll(/"id":"([0-9A-HJKMNP-TV-Z]{26})"/g)].flatMap(([, id]) => id ?? []);
    /** The JSON of a result, which can stand in a fence. */
    const jsonIn = (result = "") => JSON.parse(/^\{.*\}$/m.exec(result)?.[0] ?? "null");
    const create = (type: string, fields: object, based_on: string[] = []) => ({
      op: "create",
      type,
      fields,
      reason: "A synthetic case.",
      based_on,
    });
    const planner: Script = ({ results }) => {
      const [shifts, tasks, solved] = results;
      if (!shifts) return { tool: "query", args: { type: "calendar_event" } };
      if (!tasks) return { tool: "query", args: { type: "task" } };
      const ids = idsIn(tasks);
      if (!solved) {
        const args = { engine: "schedule", ...day, tasks: ids.map((id) => ({ id })) };
        return { tool: "solve", args: { ...args, fixed: idsIn(shifts) } };
      }
      const { placed } = jsonIn(solved) as { placed: { id: string; start: string; end: string }[] };
      const changes = placed.map(({ id, start, end }) => {
        const ref = { type: "task", id };
        const fields = { block_type: "task", ref, locked: false, reason_codes: [], start, end };
        return create("plan_block", fields, [id]);
      });
      return JSON.stringify({ summary: "Both fit around the shift.", changes });
    };
    let blocks: { start: string; end: string; ref: { id: string } }[] = [];
    let listed = "";
    const main: Script = ({ system, asked, results }) => {
      const [first, second] = results;
      if (asked.includes("Remember")) {
        if (first) return "Added.";
        const shift = { kind: "shift", title: "Synthetic shift", fixed: true, participants: [] };
        const times = { start: at("09:00"), end: at("15:00") };
        const tasks = TITLES.map((title) =>
          create("task", { kind: "task", title, status: "todo", effort_minutes: 60 }),
        );
        const changes = [create("calendar_event", { ...shift, ...times }), ...tasks];
        return { tool: "propose", args: { summary: "A shift and two tasks.", changes } };
      }
      if (asked.includes("Plan")) {
        listed = system;
        const brief = `Plan all open tasks from ${day.start} to ${day.end}.`;
        if (!first) return { tool: "run_subagent", args: { agent: "day-planner", brief } };
        return second ? "Planned." : { tool: "propose", args: jsonIn(first) };
      }
      if (!first) return { tool: "query", args: { type: "plan_block" } };
      blocks = jsonIn(first).records;
      return `${blocks.length} blocks.`;
    };
    const model = await serveModel({
      next: (request) => {
        const system = textsOf(request, "system").join("\n");
        const asked = textsOf(request, "user").join("\n");
        const script = system.includes("You plan one person's time") ? planner : main;
        return script({ system, asked, results: textsOf(request, "tool") });
      },
    });
    const { hostd, yes, serving } = nodeOf("plans", model.port);
    /** Asks, sees what waits, and approves it. */
    const approved = async (text: string) => {
      expect((await hostd("ask", text)).code).not.toBe(0);
      const { out } = await hostd("approvals");
      const [id = "", ...others] = out.match(/^[0-9A-HJKMNP-TV-Z]{26}$/gm) ?? [];
      expect(others).toEqual([]);
      return { shown: out, answer: await hostd("approve", id) };
    };
    try {
      await serving(async () => {
        say("A2, 1. the user adds the day planner of the reference pack");
        const file = "specs/fixtures/packs/day-planner.agent.json";
        const added = await yes("agents", "add", join(import.meta.dir, "../../../..", file));
        expect(added.code).toBe(0);

        say("A2, 2. a shift and two tasks, once the user approves them");
        const { answer } = await approved("Remember my shift and my tasks.");
        expect(answer).toMatchObject({ code: 0, out: "Added." });

        say("A2, 3. the day planner plans with engined, and the user approves the blocks");
        const plan = await approved("Plan 2 March 2026.");
        expect(listed).toContain("day-planner");
        for (const title of TITLES) expect(plan.shown).toContain(title);
        expect(plan.answer).toMatchObject({ code: 0, out: "Planned." });

        say("A2, 4. query shows the blocks");
        expect(await hostd("ask", "What is on 2 March?")).toMatchObject({ out: "2 blocks." });
      });
    } finally {
      await model.stop();
    }
    expect(new Set(blocks.map(({ ref }) => ref.id)).size).toBe(2);
    const spans = blocks
      .map(({ start, end }) => [Date.parse(start), Date.parse(end)] as const)
      .concat([[Date.parse(at("09:00")), Date.parse(at("15:00"))]])
      .sort(([a], [b]) => a - b);
    expect(spans[0]?.[0]).toBeGreaterThanOrEqual(Date.parse(day.start));
    expect(spans.at(-1)?.[1]).toBeLessThanOrEqual(Date.parse(day.end));
    // Nothing overlaps, and each task has its hour.
    for (const [n, [start]] of spans.entries()) {
      if (n > 0) expect(start).toBeGreaterThanOrEqual(spans[n - 1]?.[1] ?? Number.NaN);
    }
    expect(blocks.map((b) => Date.parse(b.end) - Date.parse(b.start))).toEqual([3600e3, 3600e3]);
  }, 120_000);
});
