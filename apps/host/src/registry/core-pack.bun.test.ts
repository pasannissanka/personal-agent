import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { redact } from "@hn/log";
import { CoreToolName, type LogEvent, type RegistryObject } from "@hn/spec-schema";
import { createRng, FakeClock, ulid } from "@hn/testkit";
import type { Memory } from "../harness/memory/index";
import type { Proposals } from "../harness/proposals/index";
import type { Solver } from "../harness/solver/index";
import { nodeTools } from "../mcp/server/index";
import { EventLog, entityProjector, openStore, type Store } from "../store";
import { agentDefinition, coreChecks, installPack } from "./core-pack";
import corePack from "./core-pack.json";
import { contentHash, Registry, readSurface, registryProjector } from "./index";

type Json = Record<string, unknown>;
const dirs: string[] = [];
const stores: Store[] = [];
afterEach(() => {
  for (const s of stores.splice(0)) s.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const clock = new FakeClock();
const rng = createRng("core-pack");
const stamp = () => {
  clock.advance(1000);
  return { id: ulid(rng, clock), clock: { physical: clock.now(), logical: 0, node: "node-test" } };
};

async function setup() {
  const dir = mkdtempSync(join(tmpdir(), "hn-core-pack-"));
  dirs.push(dir);
  const platform = { databaseKey: async () => redact(new Uint8Array(32).fill(7)) };
  const store = await openStore({ path: join(dir, "node.db"), platform });
  stores.push(store);
  const log = new EventLog(store, [registryProjector, entityProjector]);
  const registry = new Registry({ store, log, stamp, checks: coreChecks });
  return { store, log, registry };
}
type Node = Awaited<ReturnType<typeof setup>>;

const core = ({ registry }: Node) =>
  (["pack", "agent", "memory", "query", "surface"] as const).flatMap((kind) =>
    registry.active(kind),
  );
const names = (n: Node) => core(n).map((o) => `${o.id}@${o.version}`);
const events = ({ store }: Node) => store.all("SELECT seq FROM event").length;
/** The object with these changes and the hash that fits them. */
const sealed = (object: RegistryObject, over: Json): RegistryObject => {
  const all = { ...object, ...over, state: "draft" } as RegistryObject;
  return { ...all, content_hash: contentHash(all) };
};
const code = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    return (e as { code?: string }).code;
  }
  return "no error";
};
const ALL = corePack.map(({ id, version }) => `${id}@${version}`);
const NEXT = "99.0.0";

async function installed() {
  const n = await setup();
  expect(installPack(n.registry)).toBeGreaterThan(0);
  return { ...n, objects: core(n) };
}

describe("installPack", () => {
  test("makes the vendor's core pack active, and a second start changes nothing", async () => {
    const n = await installed();
    expect(names(n)).toEqual(ALL);
    const before = events(n);
    expect(installPack(n.registry)).toBe(0);
    expect(events(n)).toBe(before);
  });

  test("a new version replaces the old one, and the old content can come back", async () => {
    const n = await installed();
    installPack(
      n.registry,
      n.objects.map((o) => sealed(o, { version: NEXT })),
    );
    expect(names(n)).toEqual(ALL.map((name) => name.replace(/@.*/, `@${NEXT}`)));
    const sql = `SELECT state FROM registry_object WHERE version <> '${NEXT}'`;
    expect(n.store.all(sql).map((r) => r.state)).toEqual(ALL.map(() => "deprecated"));
    expect(installPack(n.registry)).toBeGreaterThan(0);
    expect(names(n)).toEqual(ALL);
  });

  test("an object that is no longer in the pack is deprecated", async () => {
    const n = await installed();
    const rest = n.objects.filter((o) => o.id !== "pack-architect");
    expect(installPack(n.registry, rest)).toBe(1);
    expect(names(n)).toEqual(ALL.filter((name) => !name.startsWith("pack-architect")));
    expect(installPack(n.registry)).toBe(1);
    expect(names(n)).toEqual(ALL);
  });

  test("goes on from what a crash left behind", async () => {
    const { objects } = await installed();
    const n = await setup();
    const refs = objects.map((o) => n.registry.submit(o, "vendor"));
    n.registry.changeState(refs[1] ?? "", "validated", "system");
    n.registry.changeState(refs[2] ?? "", "validated", "system");
    n.registry.changeState(refs[2] ?? "", "shadow", "system");
    expect(installPack(n.registry, objects)).toBeGreaterThan(0);
    expect(names(n)).toEqual(ALL);
    expect(n.store.all("SELECT ref FROM registry_object")).toHaveLength(objects.length);
  });

  test("refuses the same version with other content", async () => {
    const n = await installed();
    const other = n.objects.map((o) =>
      o.id === "coordinator" ? sealed(o, { body: { ...o.body, prompt: "Synthetic." } }) : o,
    );
    expect(code(() => installPack(n.registry, other))).toBe("registry.version_exists");
    expect(names(n)).toEqual(ALL);
  });

  test.each<[string, Json]>([
    ["no prompt", { prompt: undefined }],
    ["an unknown tier", { model: "huge" }],
    ["a tool that is no name", { tools: ["no name"] }],
    ["no maxTurns", { maxTurns: undefined }],
  ])("refuses an agent with %s", async (_what, change) => {
    const { objects } = await installed();
    const bad = objects.map((o) =>
      o.id === "coordinator"
        ? sealed(o, { body: JSON.parse(JSON.stringify({ ...o.body, ...change })) })
        : o,
    );
    const n = await setup();
    expect(code(() => installPack(n.registry, bad))).toBe("registry.invalid_object");
    expect(n.registry.active("agent").map((o) => o.id)).not.toContain("coordinator");
  });
});

describe("the Today surface", () => {
  // Bun tests run in UTC, where a UTC day would pass for a local one.
  const zone = process.env.TZ;
  beforeAll(() => {
    process.env.TZ = "Europe/Berlin";
  });
  afterAll(() => {
    process.env.TZ = zone ?? "Etc/UTC";
  });
  const NOW = Date.parse("2026-03-10T12:00:00+01:00");
  const at = (time: string) => `2026-03-${time}:00+01:00`;

  async function day(records: [type: string, payload: Json][]) {
    const n = await installed();
    n.log.append(
      records.map(([type, payload]) => {
        const s = stamp();
        return {
          ...s,
          source: "test",
          kind: `${type}.created`,
          entity_ref: { type, id: s.id },
          payload,
          provenance: { source: "testkit" },
          trust: "user",
          data_class: "pseudonymizable",
        } as LogEvent;
      }),
    );
    const read = readSurface(n.registry, n.store, "today", NOW);
    if (read.status !== "surface") throw new Error(JSON.stringify(read));
    return Object.fromEntries(Object.entries(read.results).map(([name, { data }]) => [name, data]));
  }
  const block = (start: string, end: string, block_type = "gym"): [string, Json] => [
    "plan_block",
    { block_type, start: at(start), end: at(end), locked: false, reason_codes: [] },
  ];
  const event = (kind: string, title: string, start: string, end?: string): [string, Json] => [
    "calendar_event",
    { kind, title, start: at(start), ...(end && { end: at(end) }), fixed: true, participants: [] },
  ];
  const task = (title: string, status: string, due?: string): [string, Json] => [
    "task",
    { kind: "task", title, status, ...(due && { due: at(due) }) },
  ];

  test("every surface of the pack can be read after the install", async () => {
    const n = await installed();
    const surfaces = corePack.filter(({ kind }) => kind === "surface");
    expect(surfaces.map(({ id }) => id)).toEqual(["today"]);
    for (const { id, version } of surfaces) {
      expect(readSurface(n.registry, n.store, id, NOW)).toMatchObject({
        status: "surface",
        version,
      });
    }
  });

  test("shows the plan, the shifts and appointments, and the open tasks of today, in order", async () => {
    const data = await day([
      block("10T18:00", "10T19:00"),
      block("10T07:00", "10T08:00", "meal"),
      block("11T07:00", "11T08:00", "tomorrow"),
      block("09T07:00", "09T08:00", "yesterday"),
      event("event", "Dentist", "10T15:00", "10T15:30"),
      event("shift", "Early shift", "10T08:00", "10T14:00"),
      event("event", "Tomorrow", "11T00:00", "11T01:00"),
      task("Water the plants", "todo"),
      task("Pay the rent", "in_progress", "12T10:00"),
      task("Done", "done"),
      task("Cancelled", "cancelled"),
    ]);
    expect(data.plan).toEqual({
      rows: [
        { block_type: "meal", start: at("10T07:00"), end: at("10T08:00") },
        { block_type: "gym", start: at("10T18:00"), end: at("10T19:00") },
      ],
    });
    expect(data.events).toMatchObject({ rows: [{ title: "Early shift" }, { title: "Dentist" }] });
    expect(data.tasks).toEqual({
      rows: [{ title: "Pay the rent" }, { title: "Water the plants" }],
    });
  });

  test("an empty day has empty lists", async () => {
    expect(await day([])).toEqual({
      plan: { rows: [] },
      events: { rows: [] },
      tasks: { rows: [] },
    });
  });

  test("a night shift over midnight is there on both days, and one that ended at midnight is not", async () => {
    const data = await day([
      event("shift", "Night before", "09T22:00", "10T06:00"),
      event("shift", "Night after", "10T22:00", "11T06:00"),
      event("shift", "Late shift", "09T16:00", "10T00:00"),
    ]);
    expect(data.events).toMatchObject({
      rows: [{ title: "Night before" }, { title: "Night after" }],
    });
  });

  // Known gap: one query cannot say "ends after today began, or has no end".
  test("an appointment without an end is not shown", async () => {
    expect(await day([event("event", "Open end", "10T15:00")])).toMatchObject({
      events: { rows: [] },
    });
  });
});

describe("the main agent's prompt", () => {
  const offered = [
    ...nodeTools({
      memory: {} as Memory,
      store: {} as Store,
      proposals: {} as Proposals,
      solver: {} as Solver,
      agent: () => undefined,
    }).keys(),
  ];
  /** The tools that the definition lists, and the core tools that its text names. */
  const named = ({ tools, prompt }: { tools: string[]; prompt: string }) => {
    const words = new Set(prompt.match(/[a-z]+(?:_[a-z]+)*/g));
    // `skill`, `search` and the like are also plain words, so a name of one word counts only as code.
    const isNamed = (tool: string) =>
      tool.includes("_") ? words.has(tool) : new RegExp(`\`${tool}\\b`).test(prompt);
    return [...new Set([...tools, ...CoreToolName.options.filter(isNamed)])];
  };
  const missing = (body: { tools: string[]; prompt: string }) =>
    named(body).filter((tool) => !offered.includes(tool));
  const main = corePack.find(({ id }) => id === "coordinator")?.body as unknown as {
    tools: string[];
    prompt: string;
  };

  test("C-27 lists every tool that hostd offers, and names no other", () => {
    expect([...main.tools].sort()).toEqual([...offered].sort());
    expect(named(main).sort()).toEqual([...offered].sort());
    expect(missing(main)).toEqual([]);
  });

  test.each<[string, Json, string]>([
    ["its list", { tools: ["memory", "schedule"] }, "schedule"],
    ["its text", { prompt: "Look with catalog_get." }, "catalog_get"],
    ["its text, as a call", { prompt: "Then `search(text)`." }, "search"],
  ])("C-27 the check finds a tool that hostd does not offer in %s", (_where, change, tool) => {
    expect(missing({ ...main, ...change })).toEqual([tool]);
  });
});

describe("agentDefinition", () => {
  test("C-10 gives the tier and the scope of the active agent", async () => {
    const n = await installed();
    const found = agentDefinition(n.registry, "coordinator");
    expect(found).toMatchObject({
      tier: "small",
      scope: {
        disallowedTools: [],
        dataClearance: "pseudonymizable",
        riskCeiling: "irreversible",
        maxTurns: 20,
        maxBudget: 0.5,
        spawnDepth: 1,
      },
    });
    expect(found?.scope.tools).toContain("memory");
  });

  test("C-12 is undefined for an unknown or ambiguous id", async () => {
    const n = await installed();
    expect(agentDefinition(n.registry, "nobody")).toBeUndefined();
    const twice = { active: () => [...n.objects, ...n.objects] };
    expect(agentDefinition(twice, "coordinator")).toBeUndefined();
  });
});
