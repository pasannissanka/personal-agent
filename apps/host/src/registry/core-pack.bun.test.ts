import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { redact } from "@hn/log";
import type { RegistryObject } from "@hn/spec-schema";
import { createRng, FakeClock, ulid } from "@hn/testkit";
import { EventLog, openStore, type Store } from "../store";
import { agentDefinition, coreChecks, installPack } from "./core-pack";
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
const ALL = ["core", "coordinator", "pack-architect", "home"].map((id) => `${id}@0.1.0`);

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
      n.objects.map((o) => sealed(o, { version: "0.2.0" })),
    );
    expect(names(n)).toEqual(ALL.map((name) => name.replace("0.1.0", "0.2.0")));
    const sql = "SELECT state FROM registry_object WHERE version = '0.1.0'";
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
