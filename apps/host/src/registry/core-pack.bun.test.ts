import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { redact } from "@hn/log";
import { CoreToolName, type RegistryObject } from "@hn/spec-schema";
import { createRng, FakeClock, ulid } from "@hn/testkit";
import type { Memory } from "../harness/memory/index";
import type { Proposals } from "../harness/proposals/index";
import type { Solver } from "../harness/solver/index";
import { nodeTools } from "../mcp/server/index";
import { EventLog, openStore, type Store } from "../store";
import { agentDefinition, coreChecks, installPack } from "./core-pack";
import corePack from "./core-pack.json";
import { contentHash, Registry, registryProjector } from "./index";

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
  const log = new EventLog(store, [registryProjector]);
  const registry = new Registry({ store, log, stamp, checks: coreChecks });
  return { store, registry };
}
type Node = Awaited<ReturnType<typeof setup>>;

const core = ({ registry }: Node) =>
  (["pack", "agent", "memory"] as const).flatMap((kind) => registry.active(kind));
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
