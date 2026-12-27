/** The list of agents that a run may start, read off the wire. */
import { describe, expect, test } from "bun:test";
import { DataClass, type ModelRouting } from "@hn/spec-schema";
import { createRng } from "@hn/testkit";
import { MAX_AGENTS } from "./context";
import { type Json, type Node, RUN, request, scope, setup } from "./setup.bun.test";

const CLASSES = DataClass.options;
const GRANTED = { tools: ["run_subagent"] };
const describeAgent = (id: string) => `Synthetic work of ${id}.`;
const add = (n: Node, id: string, body: Json = {}, over: Json = {}) =>
  n.activate(
    "agent",
    {
      prompt: "Synthetic prompt.",
      description: describeAgent(id),
      dataClearance: "local_only",
      ...body,
    },
    { id, author: "vendor", ...over },
  );
const USERS = { author: "user", pack: "synthetic" };
const listOf = async (n: Node, granted: Json = {}, over: Json = {}) =>
  (await n.running({ ...GRANTED, ...granted }, over)).params.agents;
const idsOf = async (...args: Parameters<typeof listOf>) =>
  ((await listOf(...args))?.entries ?? []).map(({ id }: { id: string }) => id);
/** A node whose main agent may read local_only, as one that runs on a local model does. */
const localRouting = () => {
  const routing = structuredClone(RUN.routing) as ModelRouting;
  const job = { tier: "local", maxDataClass: "local_only", fallback: ["queue"], source: "plan" };
  routing.jobs.main_agent = job as ModelRouting["jobs"][string];
  return routing;
};
const localNode = () => setup({ egress: { routing: localRouting() } });

describe("the agents that a run may start", () => {
  test("are listed with id and description, the vendor's first and then by id", async () => {
    const n = await localNode();
    add(n, "aaa", {}, USERS);
    add(n, "travel");
    add(n, "fitness");
    const entry = (id: string, trusted: boolean) => ({
      id,
      description: describeAgent(id),
      trusted,
    });
    expect(await listOf(n)).toEqual({
      entries: [entry("fitness", true), entry("travel", true), entry("aaa", false)],
      left_out: 0,
    });
  });

  test("are those of now, also for a run that goes on after a pause", async () => {
    const n = await setup();
    const ref = add(n, "fitness");
    const { wire, handle, runId } = await n.running(GRANTED);
    await wire.pause(handle);
    n.registry.changeState(ref, "deprecated", "user");
    add(n, "travel");
    const { agents } = await n.connect().resume(runId);
    expect(agents.entries.map(({ id }: { id: string }) => id)).toEqual(["travel"]);
  });

  test.each<[string, (n: Node) => void]>([
    ["is the run's own", (n) => add(n, RUN.agent, {}, { version: "1.1.0" })],
    ["is not active", (n) => n.registry.changeState(add(n, "other"), "deprecated", "user")],
    [
      "is there twice",
      (n) => {
        add(n, "other");
        add(n, "other", {}, USERS);
      },
    ],
    ["has no prompt", (n) => add(n, "other", { prompt: "" })],
    ["has no description", (n) => add(n, "other", { description: undefined })],
    [
      "has a description that is too long",
      (n) => add(n, "other", { description: "x".repeat(1025) }),
    ],
    ["says nothing of its clearance", (n) => add(n, "other", { dataClearance: "all" })],
    ["gives an answer that nobody can check", (n) => add(n, "other", { outputSchema: "core.X" })],
    [
      "is the user's and says nothing of its class, so that a cloud model may not read about it",
      (n) => add(n, "other", {}, USERS),
    ],
  ])("do not include one that %s", async (_name, change) => {
    const n = await setup();
    change(n);
    expect(await listOf(n)).toBeUndefined();
    add(n, "fitness");
    expect(await idsOf(n)).toEqual(["fitness"]);
  });

  test("C-11 a run that cannot start one gets no list", async () => {
    const n = await setup();
    add(n, "fitness");
    expect(await idsOf(n)).toEqual(["fitness"]);
    expect(await listOf(n, { tools: ["query"] })).toBeUndefined();
    expect(await listOf(n, { disallowedTools: ["run_subagent"] })).toBeUndefined();
    expect(await listOf(n, { spawnDepth: 0 })).toBeUndefined();
  });

  test("C-04 a description counts for the mark of the run that reads it", async () => {
    const n = await localNode();
    add(n, "fitness");
    const { runId } = await n.running(GRANTED);
    expect(n.dispatch.record(runId)?.mark).toBe("shareable");
    add(n, "travel", {}, USERS);
    const next = await n.running(GRANTED);
    expect(n.dispatch.record(next.runId)?.mark).toBe("local_only");
    expect(n.started.at(-1)?.[0].mark).toBe("local_only");
  });

  test.each<[string, DataClass, DataClass | undefined]>([
    // who wrote it, the class it states, the mark of the run that reads it; without a mark it is not listed
    ["user", "shareable", "shareable"],
    ["user", "pseudonymizable", "pseudonymizable"],
    ["user", "local_only", undefined],
    ["pack-architect", "shareable", undefined],
  ])(
    "C-04 a cloud model may read a description by the %s that states %s: %s",
    async (author, promptClass, mark) => {
      const n = await setup();
      add(n, "other", { promptClass }, { ...USERS, author });
      const { runId, params } = await n.running(GRANTED);
      const entry = { id: "other", description: describeAgent("other"), trusted: false };
      expect(params.agents?.entries).toEqual(mark && [entry]);
      expect(n.dispatch.record(runId)?.mark).toBe(mark ?? "shareable");
    },
  );

  test("C-19 a description that a model wrote marks the run, also on a resume", async () => {
    const stored: string[] = [];
    const n = await setup({
      onCount: () => stored.push("count"),
      onResume: () => stored.push("resume"),
      egress: { routing: localRouting() },
    });
    add(n, "travel", {}, USERS);
    const { wire, handle, runId } = await n.running(GRANTED, { briefTrusted: true });
    expect(n.started[0]?.[0].untrusted).toBe(false);
    await wire.pause(handle);
    add(n, "fitness", {}, { author: "pack-architect", pack: "synthetic" });
    await n.connect().resume(runId);
    expect(n.dispatch.record(runId)?.untrusted).toBe(true);
    expect(stored).toEqual(["count", "resume"]);
    await n.running(GRANTED, { briefTrusted: true });
    expect(n.started.at(-1)?.[0].untrusted).toBe(true);
  });

  test("a long list is cut, and says so", async () => {
    const n = await setup();
    const ids = Array.from({ length: MAX_AGENTS + 3 }, (_, i) => `a${String(i).padStart(3, "0")}`);
    for (const id of ids.toReversed()) add(n, id);
    const agents = await listOf(n);
    expect(agents.entries.map(({ id }: { id: string }) => id)).toEqual(ids.slice(0, MAX_AGENTS));
    expect(agents.left_out).toBe(3);
  });

  test("C-04 C-11 every agent in the list can really be started", async () => {
    // Property: hostd refuses none of them, whatever the clearances, the marks and who wrote them.
    const rng = createRng("agents that can start");
    let listed = 0;
    for (let i = 0; i < 100; i++) {
      const n = await (rng.pick([true, false]) ? localNode() : setup());
      const clearances = new Map<string, DataClass>();
      for (const id of ["a", "b", "c", "d"]) {
        const dataClearance = rng.pick(CLASSES);
        clearances.set(id, dataClearance);
        add(n, id, { dataClearance }, rng.pick([true, false]) ? USERS : {});
      }
      const briefClass = rng.pick(CLASSES);
      const wire = n.connect();
      const granted = { ...GRANTED, dataClearance: rng.pick(CLASSES) };
      const run = await wire.start(request({ briefClass }, granted)).catch(() => undefined);
      const agents = run?.params.agents?.entries ?? [];
      const mark = n.started[0]?.[0].mark as DataClass;
      for (const { id } of agents as { id: string }[]) {
        const child = request(
          { parentId: run?.runId as string, agent: id, briefClass: mark },
          scope({ dataClearance: clearances.get(id) as DataClass }),
        );
        await wire.start(child);
        listed++;
      }
    }
    expect(listed).toBeGreaterThan(50);
  }, 60_000);
});
