import { describe, expect, test } from "bun:test";
import type { LogEvent } from "@hn/spec-schema";
import type { RunRecord } from "../dispatch/index";
import { type Json, newId, READ, scope, setup, stamp } from "../dispatch/setup.bun.test";
import { MAX_LINES, MAX_TEXT, Memory, type MemoryEntry, memoryProjector } from "./index";

async function node(tools: Record<string, Json> = {}) {
  const n = await setup({ tools }, { projectors: [memoryProjector] });
  return { ...n, memory: new Memory({ store: n.store, log: n.log, stamp }) };
}
const run = (over: Partial<RunRecord> = {}): RunRecord => ({
  id: newId(),
  agent: "day_planner",
  definition: "",
  tier: "small",
  scope: scope(),
  turns: 0,
  spent: 0,
  mark: "shareable",
  untrusted: false,
  ...over,
});
const marked = run({ untrusted: true });
const code = (name: string) => expect.objectContaining({ code: `memory.${name}` });
/** The object in `value` whose `text` is the given one. */
function find(value: unknown, text: string): unknown {
  if (typeof value !== "object" || value === null) return undefined;
  if ((value as Json).text === text) return value;
  return Object.values(value)
    .map((v) => find(v, text))
    .find(Boolean);
}

test("C-19 tainted run memory write becomes candidate", async () => {
  const written: MemoryEntry[] = [];
  let memory: Memory | undefined;
  const remember = async (_args: Json, context: { run: RunRecord }) => {
    const entry = memory?.write(context.run, { text: "Synthetic habit." });
    if (entry) written.push(entry);
    return { status: "ok", content: null, dataClass: "shareable", trusted: true };
  };
  const n = await node({ remember: { run: remember } });
  memory = n.memory;
  const granted = { tools: ["remember", READ] };
  const { wire, handle } = await n.running(granted, { briefTrusted: true });
  await wire.call(handle, "remember");
  await wire.call(handle, READ);
  await wire.call(handle, "remember");
  expect(written.map((e) => e.state)).toEqual(["active", "candidate"]);
  expect(n.memory.list().map((e) => e.state)).toEqual(["active", "candidate"]);
});

describe("writing", () => {
  test.each([
    [false, false, "active"],
    [true, false, "candidate"],
    [false, true, "candidate"],
    [true, true, "candidate"],
  ] as const)("C-19 untrusted %p, global %p: %s", async (untrusted, isGlobal, state) => {
    const { memory } = await node();
    const by = run({ untrusted, mark: "pseudonymizable" });
    const entry = memory.write(by, { text: "Synthetic note.", global: isGlobal });
    const owner = isGlobal ? null : "day_planner";
    expect(entry).toMatchObject({ owner, state, dataClass: "pseudonymizable" });
    expect(memory.list()).toEqual([entry]);
  });

  test("text is neither empty nor longer than MAX_TEXT", async () => {
    const { memory } = await node();
    for (const text of ["", "a".repeat(MAX_TEXT + 1)]) {
      expect(() => memory.write(run(), { text })).toThrow(code("invalid_text"));
      expect(() => memory.add(text, "shareable")).toThrow(code("invalid_text"));
    }
    expect(memory.write(run(), { text: "a".repeat(MAX_TEXT) }).state).toBe("active");
  });

  const lines = (count: number, end = "\n") => Array(count).fill("x").join(end);
  test.each(["\n", "\r\n", "\r", "\u2028", "\u2029"])(
    "C-19 lines that end in %j count towards MAX_LINES",
    async (end) => {
      const { memory } = await node();
      memory.write(run(), { text: lines(MAX_LINES, end) });
      expect(() => memory.write(run(), { text: "x" })).toThrow(code("full"));
    },
  );

  test("C-19 MAX_LINES holds for each owner and state, also on promote and add", async () => {
    const { memory } = await node();
    const half = lines(MAX_LINES / 2);
    memory.write(run(), { text: half });
    const active = memory.write(run(), { text: half });
    const candidate = memory.write(marked, { text: "x" });
    memory.write(run({ agent: "coach" }), { text: "x" });
    memory.add(lines(MAX_LINES), "shareable");
    expect(() => memory.promote(candidate.id)).toThrow(code("full"));
    expect(() => memory.add("x", "shareable")).toThrow(code("full"));
    // Candidates of global memory are counted apart from the active entries.
    const guess = memory.write(run(), { text: "x", global: true });
    expect(() => memory.promote(guess.id)).toThrow(code("full"));
    memory.discard(active.id);
    expect(memory.promote(candidate.id).state).toBe("active");
  });
});

describe("reading and changing", () => {
  test("C-04 C-19 view gives own and global entries up to the clearance", async () => {
    const { memory } = await node();
    const none = memory.view(run());
    expect(none).toMatchObject({ status: "ok", dataClass: "shareable", trusted: true });
    memory.write(run({ mark: "pseudonymizable" }), { text: "own note" });
    memory.write(run({ mark: "local_only" }), { text: "private note" });
    memory.write(run({ agent: "coach" }), { text: "note of another" });
    memory.add("user rule", "shareable");
    const limited = run({ scope: scope({ dataClearance: "pseudonymizable" }) });
    const trusted = memory.view(limited);
    expect(trusted).toMatchObject({ dataClass: "pseudonymizable", trusted: true });
    expect(find(trusted.content, "own note")).toMatchObject({
      owner: "day_planner",
      state: "active",
    });
    expect(find(trusted.content, "user rule")).toMatchObject({ owner: null, state: "active" });
    expect(JSON.stringify(trusted.content)).not.toMatch(/private note|note of another/);

    memory.write(marked, { text: "guess" });
    const mixed = memory.view(run());
    expect(mixed.trusted).toBeUndefined();
    expect(mixed.dataClass).toBe("local_only");
    expect(find(mixed.content, "guess")).toMatchObject({ state: "candidate" });
    expect(find(mixed.content, "private note")).toBeDefined();
  });

  type Make = (memory: Memory) => string;
  const own: Make = (m) => m.write(run(), { text: "x" }).id;
  const guess: Make = (m) => m.write(marked, { text: "x" }).id;
  test.each([
    ["own note", own, run(), true],
    ["own candidate", guess, run(), true],
    ["own candidate, by a marked run", guess, marked, true],
    ["own note, by a marked run", own, marked, false],
    ["note of another agent", own, run({ agent: "coach" }), false],
    ["global entry", (m: Memory) => m.add("x", "shareable").id, run(), false],
    [
      "global candidate",
      (m: Memory) => m.write(run(), { text: "x", global: true }).id,
      run(),
      false,
    ],
    ["unknown id", () => newId(), run(), false],
  ] as const)("C-19 remove of an %s", async (_name, make, by, allowed) => {
    const { memory } = await node();
    const id = make(memory);
    const before = memory.list().length;
    if (allowed) memory.remove(by, id);
    else expect(() => memory.remove(by, id)).toThrow(code("not_found"));
    expect(memory.list()).toHaveLength(before - (allowed ? 1 : 0));
  });

  test("the user adds, promotes candidates and discards anything", async () => {
    const { memory } = await node();
    const added = memory.add("user rule", "local_only");
    expect(added).toMatchObject({ owner: null, state: "active", dataClass: "local_only" });
    const candidate = memory.write(marked, { text: "guess" });
    expect(memory.promote(candidate.id)).toMatchObject({ id: candidate.id, state: "active" });
    for (const id of [candidate.id, added.id, newId()]) {
      expect(() => memory.promote(id)).toThrow(code("not_found"));
    }
    memory.discard(added.id);
    memory.discard(candidate.id);
    expect(memory.list()).toEqual([]);
    expect(() => memory.discard(added.id)).toThrow(code("not_found"));
  });
});

describe("events", () => {
  async function history() {
    const n = await node();
    const candidate = n.memory.write(marked, { text: "zzcanary guess", global: true });
    const other = n.memory.write(marked, { text: "zzcanary other" });
    n.memory.add("user rule", "shareable");
    n.memory.promote(other.id);
    const real = (kind: string, at: "first" | "last" = "first") => {
      const all = n.store
        .all("SELECT body FROM event ORDER BY seq")
        .map((r) => JSON.parse(String(r.body)) as LogEvent)
        .filter((e) => e.kind === kind);
      const found = at === "first" ? all[0] : all.at(-1);
      if (!found) throw new Error(`no ${kind}`);
      return found;
    };
    return { ...n, candidate, real };
  }

  test("replay gives the same state hash", async () => {
    const n = await history();
    n.memory.discard(n.candidate.id);
    const hash = n.log.stateHash();
    const list = n.memory.list();
    expect(n.log.replay()).toBe(hash);
    expect(n.memory.list()).toEqual(list);
  });

  test.each(["untrusted", "system"] as const)(
    "C-19 a %s write of global memory never becomes active",
    async (trust) => {
      const n = await history();
      // The last write is what the user added: global and active.
      const added = n.real("memory.written", "last");
      const copy = (over: Partial<LogEvent> = {}) => {
        const at = stamp();
        return { ...added, ...at, entity_ref: { ...added.entity_ref, id: at.id }, ...over };
      };
      expect(() => n.log.append([copy({ trust })])).toThrow(code("invalid_event"));
      expect(n.log.append([copy()])).toBe(1);
    },
  );

  test("C-19 an untrusted event cannot promote", async () => {
    const n = await history();
    const promoted = n.real("memory.promoted");
    const entity_ref = { ...promoted.entity_ref, id: n.candidate.id };
    const copy = (over: Partial<LogEvent> = {}) => ({
      ...promoted,
      ...stamp(),
      entity_ref,
      ...over,
    });
    expect(() => n.log.append([copy({ trust: "untrusted" })])).toThrow(code("invalid_event"));
    expect(n.log.append([copy()])).toBe(1);
  });

  test("C-26 an error holds nothing from an entry", async () => {
    const n = await history();
    const written = n.real("memory.written");
    const failing = [
      () => n.memory.write(run(), { text: "zzcanary".repeat(MAX_TEXT) }),
      () =>
        n.memory.write(run(), {
          text: Array(MAX_LINES + 1)
            .fill("zzcanary")
            .join("\n"),
        }),
      () => n.memory.remove(run({ agent: "coach" }), n.candidate.id),
      () => n.log.append([{ ...written, ...stamp() }]),
    ];
    for (const fail of failing) {
      let message = "";
      try {
        fail();
      } catch (e) {
        message = (e as Error).message;
      }
      expect(message).toStartWith("memory.");
      expect(message).not.toContain("zzcanary");
    }
  });
});
