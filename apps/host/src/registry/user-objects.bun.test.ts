// What the user changes in the registry, on a real store: preview, apply, and who may not.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { redact } from "@hn/log";
import type { RegistryObject } from "@hn/spec-schema";
import { createRng, FakeClock, readFixtureJson, ulid } from "@hn/testkit";
import * as agentSide from "../harness/dispatch/setup.bun.test";
import type { Memory } from "../harness/memory/index";
import { nodeTools } from "../mcp/server/index";
import { EventLog, openStore, type Store } from "../store";
import { agentDefinition, installPack, nodeChecks } from "./core-pack";
import {
  applyChange,
  contentHash,
  type ObjectChange,
  previewChange,
  Registry,
  registryProjector,
} from "./index";

const dirs: string[] = [];
const stores: Store[] = [];
afterEach(() => {
  for (const s of stores.splice(0)) s.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const clock = new FakeClock();
const rng = createRng("user-objects");
const stamp = () => {
  clock.advance(1000);
  return { id: ulid(rng, clock), clock: { physical: clock.now(), logical: 0, node: "node-test" } };
};

async function setup() {
  const dir = mkdtempSync(join(tmpdir(), "hn-user-obj-"));
  dirs.push(dir);
  const platform = { databaseKey: async () => redact(new Uint8Array(32).fill(7)) };
  const store = await openStore({ path: join(dir, "node.db"), platform });
  stores.push(store);
  const log = new EventLog(store, [registryProjector]);
  const registry = new Registry({ store, log, stamp, checks: nodeChecks(() => TOOLS) });
  const events = () => store.all("SELECT seq FROM event").length;
  /** Someone else's rule, in force. */
  const other = (
    author: RegistryObject["author"],
    id: string,
    pack?: string,
    over: Pick<RegistryObject, "kind" | "body"> = { kind: "permission", body: DENY },
  ) => {
    const claim = { ...over, id, version: "1.0.0", author, ...(pack && { pack }) };
    const ref = registry.submit(
      { ...claim, state: "draft", content_hash: contentHash(claim) },
      author,
    );
    for (const to of ["validated", "shadow", "active"] as const) {
      registry.changeState(ref, to, "user");
    }
    return ref;
  };
  const make = (change: ObjectChange) =>
    applyChange(registry, change, previewChange(registry, change).change_hash);
  const ids = () => registry.inForce("permission").map(({ object: o }) => `${o.id}@${o.version}`);
  return { store, log, registry, events, other, make, ids };
}

const DENY = { rules: [{ effect: "deny", tools: ["memory"] }] };
const ASK = { rules: [{ effect: "ask", tools: ["memory"] }] };
const add = (id: string, version: string, body: object = ASK) =>
  ({ action: "add", kind: "permission", id, version, body }) as ObjectChange;
const caught = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    return e as { code?: string; issue?: string };
  }
  return { code: "no error" };
};
const code = (fn: () => unknown) => caught(fn).code;

const TOOLS = new Set(["memory", "run_subagent"]);
const WORKER = readFixtureJson<RegistryObject["body"]>(
  "agent-definition/v0/valid/plain-text-worker.json",
);
const addAgent = (id: string, version: string, over: object = {}) =>
  ({ action: "add", kind: "agent", id, version, body: { ...WORKER, ...over } }) as ObjectChange;

describe("rules of the user", () => {
  test("a preview changes nothing; the change with its hash does, and replays to the same state", async () => {
    const n = await setup();
    const change = add("mine", "1.0.1", DENY);
    const before = n.events();
    const preview = previewChange(n.registry, change);
    expect(preview).toMatchObject({ status: "change", replaces: null, effect: { looser: [] } });
    expect(n.events()).toBe(before);
    applyChange(n.registry, change, preview.change_hash);
    expect(n.ids()).toEqual(["mine@1.0.1"]);
    const [mine] = n.registry.inForce("permission");
    expect(mine?.object).toMatchObject({ author: "user", body: DENY });

    const next = add("mine", "1.0.2");
    const second = previewChange(n.registry, next);
    expect(second.replaces).toBe(mine?.ref as string);
    expect(second.effect).toMatchObject({
      looser: ["read", "draft", "reversible", "irreversible"].map((risk) => ({
        ...{ tools: "memory", risk, from: "deny", to: "ask" },
      })),
      stricter: [],
    });
    applyChange(n.registry, next, second.change_hash);
    expect(n.ids()).toEqual(["mine@1.0.2"]);

    n.make({ action: "retire", ref: n.registry.inForce("permission")[0]?.ref as string });
    expect(n.ids()).toEqual([]);
    const hash = n.log.stateHash();
    expect(n.log.replay()).toBe(hash);
  });

  test("C-12 a hash that no longer fits is refused as changed, and nothing happens", async () => {
    const n = await setup();
    n.make(add("mine", "1.0.1", DENY));
    const ref = n.registry.inForce("permission")[0]?.ref as string;
    const changes = [add("mine", "1.0.2"), { action: "retire", ref } as ObjectChange];
    const agreed = changes.map((c) => previewChange(n.registry, c).change_hash);
    // Another hash, or the hash of another change.
    const before = n.events();
    const [first, second] = changes as [ObjectChange, ObjectChange];
    expect(code(() => applyChange(n.registry, first, agreed[1] ?? ""))).toBe("registry.changed");
    expect(code(() => applyChange(n.registry, second, agreed[0] ?? ""))).toBe("registry.changed");
    expect(code(() => applyChange(n.registry, add("mine", "1.0.2", DENY), agreed[0] ?? ""))).toBe(
      "registry.changed",
    );
    expect(n.events()).toBe(before);
    // With this rule in force, less gets looser than the user was told.
    n.make(add("other", "1.0.1", ASK));
    const after = n.events();
    expect(code(() => applyChange(n.registry, second, agreed[1] ?? ""))).toBe("registry.changed");
    expect(n.events()).toBe(after);
    expect(n.ids()).toEqual(["mine@1.0.1", "other@1.0.1"]);
  });

  test("C-12 when a replacement fails on its way, the old deny stays in force", async () => {
    const n = await setup();
    n.make(add("mine", "1.0.1", DENY));
    const change = add("mine", "1.0.2");
    const { change_hash } = previewChange(n.registry, change);
    const move = n.registry.changeState.bind(n.registry);
    n.registry.changeState = (ref, to, by) => {
      if (to === "active") throw new Error("synthetic");
      return move(ref, to, by);
    };
    expect(() => applyChange(n.registry, change, change_hash)).toThrow("synthetic");
    expect(n.ids()).toEqual(["mine@1.0.1"]);
  });

  test("C-12 an object of someone else, or its id in any pack, is not the user's", async () => {
    const n = await setup();
    const refs = [n.other("vendor", "house", "core"), n.other("pack-architect", "gym", "sports")];
    const before = n.events();
    for (const ref of refs) {
      expect(code(() => previewChange(n.registry, { action: "retire", ref }))).toBe(
        "registry.not_yours",
      );
    }
    for (const id of ["house", "gym"]) {
      expect(code(() => previewChange(n.registry, add(id, "2.0.0")))).toBe("registry.not_yours");
    }
    expect(n.events()).toBe(before);
  });

  test("refuses a bad body, a used version and an unknown object", async () => {
    const n = await setup();
    n.make(add("mine", "1.0.1"));
    const before = n.events();
    const bad = { rules: [{ effect: "deny", tools: ["Memory*"] }] };
    const cases: [ObjectChange, string][] = [
      [add("mine", "1.0.2", bad), "registry.invalid_object"],
      [add("mine", "1.0.1"), "registry.version_exists"],
      [{ action: "retire", ref: "01JD0000000000000000000009" }, "registry.not_found"],
    ];
    for (const [change, expected] of cases) {
      expect(code(() => previewChange(n.registry, change))).toBe(expected);
      expect(code(() => applyChange(n.registry, change, "sha256:0"))).toBe(expected);
    }
    expect(n.events()).toBe(before);
    // A rule that is out of force cannot be retired again.
    const ref = n.registry.inForce("permission")[0]?.ref as string;
    n.make({ action: "retire", ref });
    expect(code(() => previewChange(n.registry, { action: "retire", ref }))).toBe(
      "registry.not_found",
    );
  });
});

describe("agents of the user", () => {
  const agents = ({ registry }: Awaited<ReturnType<typeof setup>>) =>
    registry.inForce("agent").map(({ object: o }) => `${o.id}@${o.version}`);

  test("a preview says what the agent may do, before and after, and the change replays to the same state", async () => {
    const n = await setup();
    const first = addAgent("mine", "1.0.0");
    const before = n.events();
    const grants = {
      ...{ tools: [], disallowed_tools: [], tier: "inherit", data_clearance: "shareable" },
      ...{ risk_ceiling: "read", prompt_class: "pseudonymizable", max_turns: 1, max_budget_usd: 0 },
    };
    expect(previewChange(n.registry, first)).toMatchObject({
      replaces: null,
      effect: { kind: "agent", before: null, after: grants },
    });
    expect(n.events()).toBe(before);
    n.make(first);
    expect(agentDefinition(n.registry, "mine")).toMatchObject({ tier: "inherit" });

    const ref = n.registry.inForce("agent")[0]?.ref as string;
    const more = { tools: ["memory"], dataClearance: "local_only", promptClass: "local_only" };
    const next = addAgent("mine", "1.0.1", more);
    expect(previewChange(n.registry, next)).toMatchObject({
      replaces: ref,
      effect: {
        before: grants,
        after: { tools: ["memory"], data_clearance: "local_only", prompt_class: "local_only" },
      },
    });
    n.make(next);
    expect(agents(n)).toEqual(["mine@1.0.1"]);

    const retire = {
      action: "retire",
      ref: n.registry.inForce("agent")[0]?.ref as string,
    } as const;
    expect(previewChange(n.registry, retire).effect).toMatchObject({
      before: { tools: ["memory"] },
      after: null,
    });
    n.make(retire);
    expect(agents(n)).toEqual([]);
    const hash = n.log.stateHash();
    expect(n.log.replay()).toBe(hash);
  });

  test("C-12 the hash also covers what the grants do not show, such as the prompt", async () => {
    const n = await setup();
    const { change_hash } = previewChange(n.registry, addAgent("mine", "1.0.0"));
    const other = addAgent("mine", "1.0.0", { prompt: "Another synthetic prompt." });
    expect(code(() => applyChange(n.registry, other, change_hash))).toBe("registry.changed");
    expect(agents(n)).toEqual([]);
  });

  test.each<[string, object, string]>([
    ["C-11 run_subagent", { tools: ["run_subagent"] }, "agent.forbidden_tool"],
    ["an unknown tool", { tools: ["memory", "mcp__web__search"] }, "agent.unknown_tool"],
    ["a core tool that is not built yet", { tools: ["memory", "solve"] }, "agent.unknown_tool"],
    ["a pattern that no tool fits", { tools: ["mcp__web__*"] }, "agent.unknown_tool"],
    ["an unknown output schema", { outputSchema: "core.Nothing" }, "agent.unknown_output_schema"],
    ["C-13 money", { riskCeiling: "money" }, "agent.invalid_body"],
    ["another field", { note: "synthetic" }, "agent.invalid_body"],
    ["no prompt class", { promptClass: undefined }, "agent.invalid_body"],
  ])("refuses an agent with %s", async (_name, over, issue) => {
    const n = await setup();
    const before = n.events();
    const body = JSON.parse(JSON.stringify({ ...WORKER, ...over }));
    const change = { ...addAgent("mine", "1.0.0"), body } as ObjectChange;
    expect(caught(() => previewChange(n.registry, change))).toMatchObject({
      ...{ code: "registry.invalid_object", issue },
    });
    expect(n.events()).toBe(before);
  });

  test("C-12 one agent per id in all packs: not beside the vendor's, nor beside the user's", async () => {
    const n = await setup();
    installPack(n.registry);
    const before = n.events();
    expect(code(() => previewChange(n.registry, addAgent("coordinator", "9.0.0")))).toBe(
      "registry.not_yours",
    );
    const vendors = n.registry.inForce("agent").find(({ object }) => object.id === "coordinator");
    const retire = { action: "retire", ref: vendors?.ref as string } as const;
    expect(code(() => previewChange(n.registry, retire))).toBe("registry.not_yours");
    expect(n.events()).toBe(before);

    n.make(addAgent("mine", "1.0.0"));
    const another = { kind: "agent", body: WORKER } as const;
    expect(caught(() => n.other("pack-architect", "mine", "sports", another))).toMatchObject({
      issue: "agent.id_taken",
    });
    expect(agentDefinition(n.registry, "mine")).toBeDefined();
  });

  test("C-11 an update that brings an agent with the id of the user's one puts the user's out of force", async () => {
    const n = await setup();
    n.make(addAgent("mine", "1.0.0"));
    const claim = {
      ...{ kind: "agent", id: "mine", pack: "core", version: "1.0.0", author: "vendor" },
      body: WORKER,
    } as const;
    const object = { ...claim, state: "draft", content_hash: contentHash(claim) };
    installPack(n.registry, [object]);
    const [mine, ...others] = n.registry.inForce("agent");
    expect([mine?.object.author, others]).toEqual(["vendor", []]);
    expect(installPack(n.registry, [object])).toBe(0);
    expect(n.log.replay()).toBe(n.log.stateHash());
  });
});

test("C-12 an agent with every tool finds no way to change a rule", async () => {
  const memory = {} as Memory;
  const names = [...nodeTools({ memory, store: {} as Store, agent: () => undefined }).keys()];
  expect(names.filter((name) => /rule|permission|object|registry/.test(name))).toEqual([]);

  const n = await agentSide.setup();
  const { wire, handle } = await n.running({ tools: ["*"], riskCeiling: "money" });
  const objects = () => n.store.all("SELECT ref, state FROM registry_object ORDER BY ref");
  const before = objects();
  const change = add("mine", "1.0.1");
  const change_hash = `sha256:${"0".repeat(64)}`;
  for (const [method, params] of [
    ["object.list", { kind: "permission" }],
    ["object.preview", { change }],
    ["object.apply", { change, change_hash }],
  ] as const) {
    wire.post(method, { handle, ...params });
    expect((await wire.answer()).error.hn_code).toBe("IPC_UNKNOWN_METHOD");
  }
  for (const tool of ["object_apply", "rules", "permission", "add_rule"]) {
    const answer = await wire.call(handle, tool, { change, change_hash } as never);
    expect([tool, answer.status]).not.toEqual([tool, "ok"]);
  }
  expect(objects()).toEqual(before);
  expect(n.registry.inForce("permission")).toEqual([]);
});
