/** What hostd puts into a run's context, read off the wire. */
import { describe, expect, test } from "bun:test";
import { DataClass, type ModelRouting } from "@hn/spec-schema";
import { createRng } from "@hn/testkit";
import { MAX_HOME, MAX_NOTES } from "../memory/index";
import { type Node, newId, RUN, request, setup } from "./setup.bun.test";
import type { RunRecord } from "./types";

const CLASSES = DataClass.options;
const AGENT = RUN.agent as string;
const mayRead = (clearance: DataClass, dataClass: DataClass) =>
  CLASSES.indexOf(dataClass) >= CLASSES.indexOf(clearance);

/** Writes a note as a run of this agent would. */
const note = (n: Node, text: string, dataClass: DataClass, over: Partial<RunRecord> = {}) =>
  n.memory.write(
    { id: newId(), agent: AGENT, mark: dataClass, untrusted: false, ...over } as RunRecord,
    {
      text,
    },
  );
const refusal = (p: Promise<unknown>) => p.catch((e: { code: string }) => e.code);

/** Pauses the run with an open approval, as a call that needs one does. */
async function paused(n: Node) {
  const run = await n.running();
  await run.wire.pause(run.handle);
  return run;
}

describe("the context of a run", () => {
  test("a run without notes gets L0 and its prompt only", async () => {
    const { params } = await (await setup()).running();
    expect(params).toMatchObject({ harness: RUN.harness, instructions: RUN.instructions });
    expect(params).not.toContainAnyKeys(["home", "notes"]);
  });

  test("L1 has the active global notes and L2 those of the agent, oldest first", async () => {
    const n = await setup();
    n.memory.add("Synthetic profile.", "shareable");
    note(n, "First synthetic note.", "shareable");
    n.memory.add("Synthetic goal.", "shareable");
    note(n, "Second synthetic note.", "shareable");
    note(n, "Of another agent.", "shareable", { agent: "researcher" });
    const { params } = await n.running();
    expect(params.home).toEqual({
      entries: ["Synthetic profile.", "Synthetic goal."],
      left_out: 0,
    });
    expect(params.notes).toEqual({
      entries: ["First synthetic note.", "Second synthetic note."],
      left_out: 0,
    });
  });

  test("C-19 a candidate is in no context until the user promotes it", async () => {
    const n = await setup();
    const { id } = note(n, "Synthetic candidate.", "shareable", { untrusted: true });
    expect((await n.running()).params).not.toHaveProperty("notes");
    n.memory.promote(id);
    expect((await n.running()).params.notes.entries).toEqual(["Synthetic candidate."]);
  });

  test("C-04 context assembly drops local_only canaries", async () => {
    // Property: whatever is stored and whoever runs, nothing above the clearance is on the wire, and all else is.
    const rng = createRng("context canaries");
    const flip = () => rng.pick([true, false]);
    for (let i = 0; i < 150; i++) {
      const n = await setup();
      const clearance = rng.pick(CLASSES);
      const planted: { text: string; dataClass: DataClass; isForRun: boolean }[] = [];
      for (let k = rng.int(0, 8); k >= 0; k--) {
        const dataClass = rng.pick(CLASSES);
        const text = `canary-${i}-${k}-end`;
        const [isGlobal, isOwn, untrusted] = [flip(), flip(), flip()];
        if (isGlobal) n.memory.add(text, dataClass);
        else note(n, text, dataClass, { untrusted, ...(!isOwn && { agent: "researcher" }) });
        planted.push({ text, dataClass, isForRun: isGlobal || (isOwn && !untrusted) });
      }
      // The prompt of the user's own agent is local_only.
      const [promptClass, briefClass] = [
        rng.pick(["local_only", "shareable"] as const),
        rng.pick(CLASSES),
      ];
      if (promptClass === "local_only") {
        n.registry.changeState(n.planner, "deprecated", "user");
        n.agent(AGENT, "canary-prompt", { author: "user", pack: "synthetic" });
      }
      const wire = n.connect();
      const run = wire.start(
        request({ tier: "local", brief: "canary-brief", briefClass }, { dataClearance: clearance }),
      );
      if (!mayRead(clearance, promptClass) || !mayRead(clearance, briefClass)) {
        expect(await refusal(run)).toBe("dispatch.above_clearance");
        expect(wire.received).toEqual([]);
        continue;
      }
      await run;
      const sent = Buffer.concat(wire.received).toString();
      // The main agent's job takes nothing local_only, whatever its clearance.
      const seen = planted.filter(
        (p) => p.isForRun && mayRead(clearance, p.dataClass) && p.dataClass !== "local_only",
      );
      expect(planted.filter(({ text }) => sent.includes(text))).toEqual(seen);
      const all = [promptClass, briefClass, ...seen.map((p) => p.dataClass)];
      const mark = CLASSES.find((c) => all.includes(c));
      expect(n.started[0]?.[0].mark).toBe(mark as DataClass);

      // A subagent sees no more than its own, narrower clearance allows.
      const narrower = rng.pick(CLASSES);
      n.agent("researcher", "Synthetic prompt.");
      const parentId = n.started[0]?.[0].id as string;
      const own = note(n, `canary-${i}-child`, rng.pick(CLASSES), { agent: "researcher" });
      const granted = { dataClearance: narrower };
      const isChild = { parentId, agent: "researcher", briefClass: mark as DataClass };
      const child = wire.start(request({ tier: "local", ...isChild }, granted));
      if (!mayRead(narrower, mark as DataClass)) {
        expect(await refusal(child)).toBe("dispatch.above_clearance");
        continue;
      }
      const { params } = await child;
      const both = [narrower, clearance].sort((a, b) => CLASSES.indexOf(b) - CLASSES.indexOf(a));
      const limit = both[0] as DataClass;
      const theirs = n.memory
        .list()
        .filter((e) => e.state === "active" && mayRead(limit, e.dataClass))
        .filter((e) => e.owner === null || e.owner === "researcher");
      expect([...(params.home?.entries ?? []), ...(params.notes?.entries ?? [])].sort()).toEqual(
        theirs.map(({ text }) => text).sort(),
      );
      expect(JSON.stringify(params).includes(own.text)).toBe(mayRead(limit, own.dataClass));
      const classes = [mark, ...theirs.map(({ dataClass }) => dataClass)];
      expect(n.started[1]?.[0].mark).toBe(CLASSES.find((c) => classes.includes(c)) as DataClass);
    }
  }, 60_000); // A slow Windows runner took 15 s.

  test("C-04 a run may see a local_only note only where its job does", async () => {
    const routing = structuredClone(RUN.routing) as ModelRouting;
    const job = { tier: "local", maxDataClass: "local_only", fallback: ["queue"], source: "plan" };
    routing.jobs.main_agent = job as ModelRouting["jobs"][string];
    const local = await setup({ egress: { routing } });
    local.memory.add("Synthetic secret.", "local_only");
    expect((await local.running()).params.home.entries).toEqual(["Synthetic secret."]);
    const cloud = await setup();
    cloud.memory.add("Synthetic secret.", "local_only");
    const { params, runId } = await cloud.running();
    expect(params).not.toHaveProperty("home");
    // Else the gateway would refuse every model call of the run.
    expect(cloud.dispatch.record(runId)?.mark).toBe("shareable");
  });

  test("a layer keeps the newest notes that fit and says how many it left out", async () => {
    const n = await setup();
    const long = (name: string) => name.padEnd(3000, ".");
    for (const name of ["a", "b", "c", "d"]) {
      n.memory.add(long(name), "shareable");
      note(n, long(name), "shareable");
    }
    // Not counted, because the run may not know of it.
    note(n, "Synthetic secret.", "local_only");
    const { params } = await n.running({ dataClearance: "shareable" });
    expect(params.home).toEqual({ entries: [long("d")], left_out: 3 });
    expect(params.notes).toEqual({ entries: [long("c"), long("d")], left_out: 2 });
    const size = (texts: string[]) => texts.join("").length;
    expect(size(params.home.entries)).toBeLessThanOrEqual(MAX_HOME);
    expect(size(params.notes.entries)).toBeLessThanOrEqual(MAX_NOTES);
  });

  test("L0 and the prompt are never cut: a run with one that is too long does not start", async () => {
    const n = await setup();
    const whole = "x".repeat(65_536);
    n.pack(whole, { version: "1.1.0" });
    n.agent(AGENT, whole, { version: "1.1.0" });
    expect((await n.running()).params).toMatchObject({ harness: whole, instructions: whole });
    n.pack(`${whole}x`, { version: "1.2.0" });
    expect(await refusal(n.connect().start())).toBe("dispatch.invalid_request");
  });

  test.each<[string, (n: Node) => void]>([
    ["is empty", (n) => n.pack("", { version: "1.1.0" })],
    ["is no text", (n) => n.pack(7, { version: "1.1.0" })],
    [
      "has another name",
      (n) =>
        n.activate(
          "pack",
          { system: [{ name: "reader", prompt: "x" }] },
          { id: "core", author: "vendor", version: "1.1.0" },
        ),
    ],
  ])("C-12 no run starts or resumes when the harness prompt %s", async (_name, change) => {
    const n = await setup();
    const run = await paused(n);
    change(n);
    const wire = n.connect();
    expect(await refusal(wire.start())).toBe("dispatch.no_harness_prompt");
    expect(await refusal(wire.resume(run.runId))).toBe("dispatch.no_harness_prompt");
    expect(wire.received).toEqual([]);
    expect(n.dispatch.isPaused(run.runId)).toBe(true);
  });

  test("C-12 only the vendor's core pack can bring the harness prompt", async () => {
    const n = await setup();
    const active: Node["registry"]["active"] = (kind) =>
      n.registry.active(kind).map((o) => (kind === "pack" ? { ...o, author: "user" } : o));
    const other = await setup({ registry: { active } });
    expect(await refusal(other.connect().start())).toBe("dispatch.no_harness_prompt");
  });

  test("C-04 a resumed run gets the notes of now, and the store hears that its mark rose", async () => {
    const stored: string[] = [];
    const n = await setup({
      onCount: () => stored.push("count"),
      onResume: () => stored.push("resume"),
    });
    const { id } = n.memory.add("Old synthetic note.", "shareable");
    const run = await n.running({ dataClearance: "pseudonymizable" });
    const { runId } = run;
    await run.wire.pause(run.handle);
    n.memory.discard(id);
    n.memory.add("New synthetic note.", "pseudonymizable");
    n.memory.add("Synthetic secret.", "local_only");
    const params = await n.connect().resume(runId);
    expect(params.home).toEqual({ entries: ["New synthetic note."], left_out: 0 });
    expect(params.harness).toBe(RUN.harness);
    expect(stored).toEqual(["count", "resume"]);
    expect(n.dispatch.record(runId)?.mark).toBe("pseudonymizable");
  });

  test("C-04 a run ends when its new mark cannot be stored before a resume", async () => {
    const n = await setup({
      onCount: () => {
        throw new Error("synthetic disk failure");
      },
    });
    const { runId } = await paused(n);
    n.memory.add("New synthetic note.", "pseudonymizable");
    const wire = n.connect();
    expect(await refusal(wire.resume(runId))).toBe("dispatch.unknown_run");
    expect(wire.received).toEqual([]);
    expect(n.ended.map(([ended]) => ended)).toEqual([runId]);
  });
});

describe("compaction of a run", () => {
  const PROMPT = "Synthetic prompt for a summary.";
  const job = { tier: "inherit", fallback: ["queue"], source: "plan" };
  /** A node whose core pack has the prompt, and whose tiers have these windows. */
  async function node(
    windows: Partial<Record<"local" | "small" | "large", number>> = {},
    jobs: object = {},
  ) {
    const routing = structuredClone(RUN.routing) as ModelRouting;
    for (const [tier, tokens] of Object.entries(windows)) {
      routing.tiers[tier as "small"].contextTokens = tokens;
    }
    Object.assign(routing.jobs, { compaction: job, ...jobs });
    if (!routing.jobs.compaction) delete routing.jobs.compaction;
    const n = await setup({ egress: { routing } });
    const system = [
      { name: "harness", prompt: RUN.harness },
      { name: "compaction", prompt: PROMPT },
    ];
    n.activate("pack", { system }, { id: "core", author: "vendor", version: "1.1.0" });
    return n;
  }
  const rulesOf = async (n: Node, tier: RunRecord["tier"] = "inherit") =>
    (await n.running({}, { tier })).params.compaction;

  test("agentd gets the prompt of the core pack and 70% of the window of the run's tier", async () => {
    const n = await node({ small: 100_000, local: 10_000 });
    expect(await rulesOf(n)).toEqual({ instructions: PROMPT, at_tokens: 70_000 });
    expect(await rulesOf(n, "local")).toEqual({ instructions: PROMPT, at_tokens: 7000 });
  });

  test("the smallest window counts when a call can move to another tier", async () => {
    const main_agent = {
      tier: "small",
      maxDataClass: "shareable",
      fallback: ["large", "queue"],
      source: "plan",
    };
    const n = await node({ small: 100_000, large: 50_000 }, { main_agent });
    expect((await rulesOf(n)).at_tokens).toBe(35_000);
  });

  test("a tier without a window in the routing gets a careful guess", async () => {
    expect((await rulesOf(await node(), "local")).at_tokens).toBe(5734);
    expect((await rulesOf(await node())).at_tokens).toBe(89_600);
  });

  test("a resumed run gets the rules again", async () => {
    const n = await node({ small: 100_000 });
    const { runId } = await paused(n);
    const params = await n.connect().resume(runId);
    expect(params.compaction).toEqual({ instructions: PROMPT, at_tokens: 70_000 });
  });

  test("without the prompt or the job a run starts and is never compacted", async () => {
    const n = await node();
    n.pack(RUN.harness, { version: "1.2.0" });
    expect(await rulesOf(n)).toBeUndefined();
    expect(await rulesOf(await node({}, { compaction: undefined }))).toBeUndefined();
  });
});
