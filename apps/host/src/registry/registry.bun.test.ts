import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inspect } from "node:util";
import { redact } from "@hn/log";
import { type LogEvent, RegistryKind, type RegistryObject, RegistryState } from "@hn/spec-schema";
import { createRng, FakeClock, makeEntity, ulid } from "@hn/testkit";
import type { PlatformPort } from "../platform";
import { EventLog, entityProjector, openStore, type Store, StoreError } from "../store";
import { type BodyCheck, contentHash, Registry, RegistryError, registryProjector } from "./index";

type Json = Record<string, unknown>;
type State = RegistryState;
type Checks = Partial<Record<RegistryKind, BodyCheck>>;

const CANARY = `zzcanary${"q".repeat(8)}`;
const KINDS = RegistryKind.options;
const STATES = RegistryState.options;
const PASS: Checks = Object.fromEntries(KINDS.map((k) => [k, () => []]));

const dirs: string[] = [];
const stores: Store[] = [];
afterEach(() => {
  for (const s of stores.splice(0)) s.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const clock = new FakeClock();
const rng = createRng("registry");
const newId = () => ulid(rng, clock);
const stamp = () => {
  clock.advance(1000);
  return { id: newId(), clock: { physical: clock.now(), logical: 0, node: "node-test" } };
};

function tempPath(): string {
  const dir = mkdtempSync(join(tmpdir(), "hn-registry-"));
  dirs.push(dir);
  return join(dir, "node.db");
}
const platform: PlatformPort = { databaseKey: async () => redact(new Uint8Array(32).fill(7)) };
async function setup(checks: Checks = PASS, path = tempPath()) {
  const store = await openStore({ path, platform });
  stores.push(store);
  const log = new EventLog(store, [entityProjector, registryProjector]);
  return { store, log, path, registry: new Registry({ store, log, stamp, checks }) };
}
type Node = Awaited<ReturnType<typeof setup>>;

/** A claim whose hash covers its final fields. `pack: undefined` leaves the key out. */
function claim(over: Json = {}): RegistryObject {
  const base: Json = { kind: "skill", id: "planner", pack: "day-planner", version: "1.0.0" };
  const all: Json = { ...base, state: "draft", author: "user", body: {}, ...over };
  if (all.pack === undefined) delete all.pack;
  return { content_hash: contentHash(all), ...all } as RegistryObject;
}
const submit = (n: Node, over: Json = {}) => {
  const object = claim(over);
  return n.registry.submit(object, object.author);
};

/** The changes that lead from draft to each state. */
const PATH: Record<State, State[]> = {
  draft: [],
  validated: ["validated"],
  shadow: ["validated", "shadow"],
  active: ["validated", "shadow", "active"],
  deprecated: ["validated", "shadow", "active", "deprecated"],
  retired: ["retired"],
};
function move(n: Node, ref: string, to: State): string {
  for (const state of PATH[to]) n.registry.changeState(ref, state, "user");
  return ref;
}

const events = (s: Store): LogEvent[] =>
  s.all("SELECT body FROM event ORDER BY seq").map((r) => JSON.parse(String(r.body)));
const rows = (s: Store) =>
  s
    .all("SELECT * FROM registry_object")
    .map((r) => JSON.stringify(r))
    .sort();
const snapshot = (n: Node) => ({
  events: events(n.store),
  rows: rows(n.store),
  hash: n.log.stateHash(),
});

/** The call throws this code, changes nothing and puts no content in the error (C-26). */
function refused(n: Node, fn: () => unknown, code: string) {
  const before = snapshot(n);
  let error: unknown;
  try {
    fn();
  } catch (e) {
    error = e;
  }
  expect(error).toBeInstanceOf(RegistryError);
  const e = error as RegistryError;
  expect(e.code as string).toBe(code);
  const text = [e.message, e.stack, JSON.stringify(e), String(e.cause), inspect(e)];
  expect(text.join("\n")).not.toContain(CANARY);
  expect(snapshot(n)).toEqual(before);
}

/** An event written past the Registry. */
function raw(kind: string, ref: string, payload: object, extra: Partial<LogEvent> = {}): LogEvent {
  const at = stamp();
  return {
    ...at,
    source: "test",
    kind,
    entity_ref: { type: "registry_object", id: ref || at.id },
    payload: payload as Json,
    provenance: { source: "testkit" },
    trust: "user",
    data_class: "local_only",
    ...extra,
  };
}
const stateEvent = (ref: string, state: string, extra: Partial<LogEvent> = {}) =>
  raw("registry_object.state_changed", ref, { state }, extra);

describe("contentHash", () => {
  test("is SHA-256 of canonical JSON, with integer-like keys sorted as text", () => {
    const body = { é: 0, b: [true, null, "é"], B: 0, "9": 1, "10": 2 };
    const object = { version: "1.0.0", kind: "skill", id: "planner", author: "user", body };
    const text =
      '{"author":"user","body":{"10":2,"9":1,"B":0,"b":[true,null,"é"],"é":0},"id":"planner","kind":"skill","version":"1.0.0"}';
    const expected = `sha256:${createHash("sha256").update(text).digest("hex")}`;
    expect(contentHash(object)).toBe(expected);
    expect(contentHash({ ...object, state: "active", content_hash: "sha256:0" })).toBe(expected);
  });

  test.each<[string, Json]>([
    ["kind", { kind: "hook" }],
    ["id", { id: "other" }],
    ["pack", { pack: "other" }],
    ["version", { version: "1.0.1" }],
    ["author", { author: "vendor" }],
    ["body", { body: { a: 1 } }],
  ])("changes with %s", (_name, over) => {
    expect(claim(over).content_hash).not.toBe(claim().content_hash);
  });
});

describe("submit", () => {
  test("C-30 starts at draft whatever the claim says, as one submitted event", async () => {
    const n = await setup();
    const object = claim({ state: "active" });
    const ref = n.registry.submit(object, "user");
    const stored = { ...object, state: "draft" as const };
    expect(n.registry.get(ref)).toEqual(stored);
    expect(n.registry.active("skill")).toEqual([]);
    expect(events(n.store)).toHaveLength(1);
    expect(events(n.store)[0]).toMatchObject({
      id: ref,
      kind: "registry_object.submitted",
      entity_ref: { type: "registry_object", id: ref },
      payload: stored,
      data_class: "local_only",
    });
    expect(rows(n.store)).toHaveLength(1);
  });

  test("takes the author from the argument, then checks the hash", async () => {
    const n = await setup();
    const lie = claim({ author: "vendor" });
    refused(n, () => n.registry.submit(lie, "user"), "registry.hash_mismatch");
    const honest = { ...lie, content_hash: claim({ author: "user" }).content_hash };
    const ref = n.registry.submit(honest, "user");
    expect(n.registry.get(ref)?.author).toBe("user");
  });

  test.each([
    ["vendor", "system"],
    ["user", "user"],
    ["pack-architect", "untrusted"],
  ])("an object by %s is logged with trust %s", async (author, trust) => {
    const n = await setup();
    submit(n, { author });
    expect(events(n.store)[0]?.trust as string).toBe(trust);
  });

  test.each<[string, unknown]>([
    ["null", null],
    ["a string", CANARY],
    ["an array", [claim()]],
    ["a number", 42],
    ["an extra key", claim({ [CANARY]: CANARY })],
    ["an unknown kind", claim({ kind: CANARY })],
    ["a bad id", claim({ id: CANARY.toUpperCase() })],
    ["a body that is a string", claim({ body: CANARY })],
    ["no state", { ...claim(), state: undefined }],
    ["a tool without a pack", claim({ kind: "tool", id: CANARY, pack: undefined })],
    ["a pack with a pack", claim({ kind: "pack", id: CANARY })],
  ])("refuses %s as registry.invalid_object", async (_name, bad) => {
    const n = await setup();
    refused(n, () => n.registry.submit(bad, "user"), "registry.invalid_object");
  });

  test("a hash that does not match is refused", async () => {
    const n = await setup();
    const bad = { ...claim({ id: CANARY }), body: { note: CANARY } };
    refused(n, () => n.registry.submit(bad, "user"), "registry.hash_mismatch");
  });

  test("C-14 a tool name may have 64 characters and not 65", async () => {
    const n = await setup();
    const tool = { kind: "tool", pack: "p".repeat(28) };
    expect(submit(n, { ...tool, id: "t".repeat(28) })).toBeString();
    const long = claim({ ...tool, id: "t".repeat(29) });
    refused(n, () => n.registry.submit(long, "user"), "registry.invalid_object");
  });

  test.each<State>(["draft", "active", "retired"])(
    "a version that exists in state %s cannot be submitted again",
    async (state) => {
      const n = await setup();
      move(n, submit(n, { id: CANARY }), state);
      for (const over of [{}, { body: { note: CANARY } }]) {
        refused(n, () => submit(n, { id: CANARY, ...over }), "registry.version_exists");
      }
      // Authors number their versions separately, so a draft cannot use up a number of someone else.
      const others = [{ author: "pack-architect" }, { version: "1.0.1" }, { pack: "other" }];
      for (const other of [...others, { kind: "hook" }]) {
        expect(submit(n, { id: CANARY, ...other })).toBeString();
      }
    },
  );

  const pack = { kind: "pack", id: CANARY, pack: undefined };
  const member = { pack: CANARY };
  const loose = { kind: "engine", id: CANARY, pack: undefined };
  const next = { version: "2.0.0" };
  const vendor = { author: "vendor" };
  const architect = { author: "pack-architect" };
  const server = { kind: "mcp_server", id: CANARY };
  // biome-ignore format: compact table of the object in force, the new one, and "may both exist"
  const OWNERS: [string, Json, Json, boolean][] = [
    ["vendor pack, user member", { ...pack, ...vendor }, member, false],
    ["user member, vendor pack", member, { ...pack, ...vendor }, false],
    ["vendor member, architect member", { ...member, ...vendor }, { ...member, kind: "hook", ...architect }, false],
    ["vendor pack, vendor member", { ...pack, ...vendor }, { ...member, ...vendor }, true],
    ["architect pack, user member", { ...pack, ...architect }, member, true],
    ["vendor object, user version", { ...loose, ...vendor }, { ...loose, ...next }, false],
    ["user object, vendor version", loose, { ...loose, ...next, ...vendor }, false],
    ["user object, architect version", loose, { ...loose, ...next, ...architect }, true],
    ["vendor object, user other kind", { ...loose, ...vendor }, { ...loose, kind: "hook" }, true],
    ["vendor object, user other id", { ...loose, ...vendor }, { ...loose, id: "other" }, true],
    ["one MCP server id in two packs", { ...server, pack: undefined }, { ...server, pack: "other" }, false],
    ["two versions of an MCP server", server, { ...server, ...next }, true],
  ];
  for (const state of ["active", "deprecated"] as const) {
    test.each(OWNERS)(`C-15 ownership (${state}): %s`, async (_name, first, second, allowed) => {
      const n = await setup();
      // Submitted before the first one was in force, so only the activation can refuse it.
      const early = submit(n, { ...second, version: "3.0.0" });
      move(n, submit(n, first), state);
      if (allowed) {
        expect(submit(n, second)).toBeString();
        move(n, early, "active");
      } else {
        refused(n, () => submit(n, second), "registry.pack_owned");
        move(n, early, "shadow");
        const activate = () => n.registry.changeState(early, "active", "user");
        refused(n, activate, "registry.pack_owned");
      }
    });
  }

  test("C-15 what was never in force, or is retired, owns no name", async () => {
    const n = await setup();
    submit(n, { ...pack, ...architect });
    move(n, submit(n, { ...member, ...architect }), "shadow");
    n.registry.changeState(move(n, submit(n, member), "deprecated"), "retired", "user");
    move(n, submit(n, { ...pack, ...vendor }), "active");
    expect(n.registry.active("pack")).toHaveLength(1);
  });

  test("C-15 the name core is always the vendor's", async () => {
    const n = await setup();
    for (const over of [{ ...pack, id: "core" }, { pack: "core" }]) {
      for (const who of [{}, architect]) {
        refused(n, () => submit(n, { ...over, ...who }), "registry.pack_owned");
      }
      expect(submit(n, { ...over, ...vendor })).toBeString();
    }
  });

  test.each<[string, Json]>([
    ["100000 levels", JSON.parse(`${'{"a":'.repeat(100_000)}1${"}".repeat(100_000)}`)],
    ["300 KiB", { blob: "x".repeat(300 * 1024) }],
  ])("a body with %s gives a typed error", async (name, body) => {
    const n = await setup();
    // The deep body gets a dummy hash: hashing it here would overflow the test.
    const bad = name === "300 KiB" ? claim({ body }) : { ...claim(), body };
    const before = snapshot(n);
    let error: unknown;
    try {
      n.registry.submit(bad, "user");
    } catch (e) {
      error = e;
    }
    expect(error instanceof RegistryError || error instanceof StoreError).toBe(true);
    expect(snapshot(n)).toEqual(before);
  });
});

describe("changeState", () => {
  const LEGAL: Record<State, State[]> = {
    draft: ["validated", "retired"],
    validated: ["shadow", "retired"],
    shadow: ["active", "retired"],
    active: ["deprecated"],
    deprecated: ["active", "retired"],
    retired: [],
  };
  test.each(STATES.flatMap((a) => STATES.map((b) => [a, b] as const)))(
    "C-15 %s to %s",
    async (from, to) => {
      const n = await setup();
      const ref = move(n, submit(n), from);
      const change = () => n.registry.changeState(ref, to, "user");
      if (!LEGAL[from].includes(to)) {
        refused(n, change, "registry.illegal_transition");
        return;
      }
      const count = events(n.store).length;
      change();
      expect(n.registry.get(ref)?.state).toBe(to);
      expect(events(n.store).slice(count)).toMatchObject([
        {
          kind: "registry_object.state_changed",
          entity_ref: { type: "registry_object", id: ref },
          payload: { state: to },
          trust: "user",
          data_class: "local_only",
        },
      ]);
    },
  );

  test("a change by the system is logged with trust system", async () => {
    const n = await setup();
    n.registry.changeState(submit(n), "validated", "system");
    expect(events(n.store).at(-1)?.trust).toBe("system");
  });

  test("an unknown ref is not found", async () => {
    const n = await setup();
    const ref = newId();
    expect(n.registry.get(ref)).toBeUndefined();
    refused(n, () => n.registry.changeState(ref, "validated", "user"), "registry.not_found");
  });

  const gated: [State, State][] = [
    ["draft", "validated"],
    ["validated", "shadow"],
    ["shadow", "active"],
    ["deprecated", "active"],
  ];
  const failing: [string, BodyCheck | undefined, string][] = [
    ["returns issues", () => [{ code: "body.bad" }], "registry.invalid_object"],
    ["returns no list", (() => "") as unknown as BodyCheck, "registry.invalid_object"],
    [
      "throws",
      () => {
        throw new Error(CANARY);
      },
      "registry.invalid_object",
    ],
    ["is not registered", undefined, "registry.unsupported_kind"],
  ];
  for (const [from, to] of gated) {
    for (const [name, check, code] of failing) {
      test(`C-30 ${from} to ${to} is refused when the check ${name}`, async () => {
        let broken = false;
        const seen: unknown[] = [];
        const checks: Checks = {
          skill: (body, object, registry) => {
            seen.push(body);
            return broken && check ? check(body, object, registry) : [];
          },
        };
        const n = await setup(checks);
        const ref = move(n, submit(n, { body: { note: CANARY } }), from);
        broken = true;
        if (!check) delete checks.skill;
        const later = new Registry({ store: n.store, log: n.log, stamp, checks });
        refused(n, () => later.changeState(ref, to, "user"), code);
        expect(later.get(ref)?.state).toBe(from);
        for (const body of seen) expect(body).toEqual({ note: CANARY });
      });
    }
  }

  test("C-30 a stored object that no longer fits the spec is refused", async () => {
    const n = await setup();
    const ref = submit(n);
    const damaged = JSON.stringify({ ...claim(), body: CANARY });
    n.store.run("UPDATE registry_object SET object = ? WHERE ref = ?", damaged, ref);
    refused(n, () => n.registry.changeState(ref, "validated", "user"), "registry.invalid_object");
  });

  test("C-15 the same id in another pack or of another kind stays active", async () => {
    const n = await setup();
    const same = [{}, { pack: "other" }, { kind: "hook" }, { pack: undefined }];
    const refs = same.map((over) => move(n, submit(n, over), "active"));
    move(n, submit(n, { version: "2.0.0" }), "active");
    const states = refs.map((ref) => n.registry.get(ref)?.state as string);
    expect(states).toEqual(["deprecated", "active", "active", "active"]);
  });

  test.each<[State, State]>([
    ["draft", "retired"],
    ["active", "deprecated"],
    ["deprecated", "retired"],
  ])("%s to %s needs no check", async (from, to) => {
    const n = await setup();
    const ref = move(n, submit(n), from);
    const bare = new Registry({ store: n.store, log: n.log, stamp });
    bare.changeState(ref, to, "user");
    expect(bare.get(ref)?.state).toBe(to);
  });

  test("activating a version deprecates the active one in one append, and back again", async () => {
    let reject = false;
    const n = await setup({ skill: () => (reject ? [{ code: "body.bad" }] : []) });
    const old = move(n, submit(n), "active");
    const fresh = move(n, submit(n, { version: "2.0.0" }), "shadow");
    reject = true;
    refused(n, () => n.registry.changeState(fresh, "active", "user"), "registry.invalid_object");
    expect(n.registry.get(old)?.state).toBe("active");
    reject = false;
    const append = spyOn(n.log, "append");
    for (const [on, off] of [
      [fresh, old],
      [old, fresh],
    ] as const) {
      append.mockClear();
      n.registry.changeState(on, "active", "user");
      expect(append).toHaveBeenCalledTimes(1);
      expect(n.registry.get(off)?.state).toBe("deprecated");
      expect(n.registry.active("skill")).toEqual([n.registry.get(on) as RegistryObject]);
    }
  });

  test("active lists one kind, sorted by pack, then id", async () => {
    const n = await setup();
    for (const [p, id] of [
      ["beta", "alpha"],
      ["alpha", "zulu"],
      ["alpha", "beta"],
    ]) {
      move(n, submit(n, { pack: p, id }), "active");
    }
    move(n, submit(n, { kind: "hook" }), "active");
    move(n, submit(n, { id: "idle" }), "shadow");
    const names = n.registry.active("skill").map((o) => `${o.pack}/${o.id}/${o.state}`);
    expect(names).toEqual(["alpha/beta/active", "alpha/zulu/active", "beta/alpha/active"]);
  });
});

describe("projector", () => {
  test("accepts a well-formed hand-made event", async () => {
    const n = await setup();
    const event = raw("registry_object.submitted", "", claim());
    expect(n.log.append([event])).toBe(1);
    expect(n.registry.get(event.id)).toEqual(claim());
  });

  const submitted = (object: object, ref = "", extra: Partial<LogEvent> = {}) =>
    raw("registry_object.submitted", ref, object, extra);
  const task = (id: string) => ({ entity_ref: { type: "task", id } });
  type Bad = [string, string, (ref: string) => LogEvent];
  test.each<Bad>([
    [
      "a submitted state other than draft",
      "invalid_event",
      () => submitted(claim({ id: CANARY, state: "active" })),
    ],
    [
      "a wrong hash",
      "hash_mismatch",
      () => submitted({ ...claim({ id: CANARY }), body: { [CANARY]: 1 } }),
    ],
    [
      "a ref that is not the event id",
      "invalid_event",
      () => submitted(claim({ id: CANARY }), newId()),
    ],
    [
      "a submitted entity type",
      "invalid_event",
      () => submitted(claim({ id: CANARY }), "", task(newId())),
    ],
    [
      "an author that the trust does not fit",
      "invalid_event",
      () => submitted(claim({ id: CANARY, author: "vendor" }), "", { trust: "untrusted" }),
    ],
    [
      "an untrusted state change",
      "invalid_event",
      (ref) => stateEvent(ref, "validated", { trust: "untrusted" }),
    ],
    [
      "an extra payload key",
      "invalid_event",
      (ref) => raw("registry_object.state_changed", ref, { state: "validated", [CANARY]: 1 }),
    ],
    ["an unknown state", "invalid_event", (ref) => stateEvent(ref, CANARY)],
    ["a state entity type", "invalid_event", (ref) => stateEvent(ref, "validated", task(ref))],
    ["a skipped transition", "illegal_transition", (ref) => stateEvent(ref, "active")],
  ])("C-15 refuses %s", async (_name, code, bad) => {
    const n = await setup();
    const ref = submit(n);
    refused(n, () => n.log.append([bad(ref)]), `registry.${code}`);
  });

  test("C-15 refuses a second active version", async () => {
    const n = await setup();
    move(n, submit(n), "active");
    const second = move(n, submit(n, { version: "2.0.0" }), "shadow");
    refused(n, () => n.log.append([stateEvent(second, "active")]), "registry.already_active");
  });
});

describe("replay", () => {
  async function replays(n: Node) {
    const before = snapshot(n);
    expect(n.log.replay()).toBe(before.hash);
    expect(snapshot(n)).toEqual(before);
    n.store.close();
    const again = await setup(PASS, n.path);
    expect(again.log.replay()).toBe(before.hash);
    expect(snapshot(again)).toEqual(before);
    const other = await setup();
    other.log.append(before.events);
    expect(other.log.stateHash()).toBe(before.hash);
  }

  test("registry and entity events rebuild the same state, also after reopening", async () => {
    const n = await setup();
    const empty = n.log.stateHash();
    const ref = submit(n);
    expect(n.log.stateHash()).not.toBe(empty);
    const { id, data_class, trust, provenance, created_at, updated_at, ...fields } = makeEntity(
      "task",
      { seed: 1 },
    );
    const extra = { entity_ref: { type: "task", id: newId() } };
    n.log.append([raw("task.created", "", fields, extra)]);
    const submittedHash = n.log.stateHash();
    move(n, ref, "active");
    expect(n.log.stateHash()).not.toBe(submittedHash);
    await replays(n);
  });

  test("a random walk replays, with never two active versions of one identity", async () => {
    const n = await setup();
    const random = createRng("registry-walk");
    const refs: string[] = [];
    let activations = 0;
    for (let step = 0; step < 500; step++) {
      try {
        if (refs.length === 0 || random.next() < 0.05) {
          const id = random.pick(["one", "two", "three"]);
          refs.push(submit(n, { id, version: `${step}.0.0` }));
        } else {
          const to = random.pick(STATES.filter((s) => s !== "retired" || random.next() < 0.2));
          n.registry.changeState(random.pick(refs), to, "user");
          if (to === "active") activations++;
        }
      } catch (error) {
        if (!(error instanceof RegistryError)) throw error;
      }
      const ids = refs
        .map((ref) => n.registry.get(ref))
        .flatMap((o) => (o?.state === "active" ? [o.id] : []));
      expect(new Set(ids).size).toBe(ids.length);
    }
    expect(activations).toBeGreaterThan(3);
    await replays(n);
  }, 20_000);
});

describe("a server whose tools have changed", () => {
  const tool = (description: string, input_schema: Json = { type: "object" }) => ({
    name: "search",
    description,
    input_schema,
  });
  const OLD = tool("Synthetic search.");
  const NEW = tool(`Synthetic search. ${CANARY}`);
  const server = { kind: "mcp_server", id: "notes", body: { tools: [OLD] } };
  const active = async (over: Json = {}) => {
    const n = await setup();
    return { n, ref: move(n, submit(n, { ...server, ...over }), "active") };
  };

  test("C-16 it is deprecated, and both definitions are kept, also after a replay", async () => {
    const { n, ref } = await active();
    expect(n.registry.suspension(ref)).toBeUndefined();
    const count = events(n.store).length;
    const append = spyOn(n.log, "append");
    n.registry.suspend(ref, [NEW]);
    expect(append).toHaveBeenCalledTimes(1);
    expect(events(n.store).slice(count)).toMatchObject([
      { kind: "registry_object.state_changed", trust: "system", payload: { state: "deprecated" } },
      { kind: "registry_object.drifted", trust: "untrusted", payload: { tools: [NEW] } },
    ]);
    expect(n.registry.get(ref)).toMatchObject({ state: "deprecated", body: server.body });
    expect(n.registry.suspension(ref)).toEqual({ tools: [NEW] });
    expect(n.registry.active("mcp_server")).toEqual([]);
    const before = snapshot(n);
    expect(n.log.replay()).toBe(before.hash);
    n.store.close();
    const again = await setup(PASS, n.path);
    expect(snapshot(again)).toEqual(before);
    expect(again.registry.suspension(ref)).toEqual({ tools: [NEW] });
  });

  test.each<[string, Json, State]>([
    ["another kind", { kind: "skill" }, "active"],
    ["a server that is not active", {}, "shadow"],
    ["a deprecated server", {}, "deprecated"],
  ])("suspend refuses %s and writes nothing", async (_, over, state) => {
    const n = await setup();
    const ref = move(n, submit(n, { ...server, ...over }), state);
    const before = snapshot(n);
    expect(() => n.registry.suspend(ref, [NEW])).toThrow(RegistryError);
    expect(snapshot(n)).toEqual(before);
  });

  test.each<[string, ReturnType<typeof tool>[] | undefined]>([
    ["too large", [tool("x".repeat(2 * 1024 * 1024))]],
    ["too deep", [tool("x", JSON.parse(`${'{"a":'.repeat(100_000)}1${"}".repeat(100_000)}`))]],
    ["with the key __proto__", [tool("x", JSON.parse('{"__proto__":{"a":1}}'))]],
    ["not given", undefined],
  ])("C-16 it is suspended also when its tools are %s", async (_, found) => {
    const { n, ref } = await active();
    n.registry.suspend(ref, found);
    expect(n.registry.get(ref)?.state).toBe("deprecated");
    expect(n.registry.suspension(ref)).toEqual({});
    expect(events(n.store).at(-1)?.payload).toEqual({});
  });

  test("an empty list of tools is kept as one", async () => {
    const { n, ref } = await active();
    n.registry.suspend(ref, []);
    expect(n.registry.suspension(ref)).toStrictEqual({ tools: [] });
    expect(events(n.store).at(-1)?.payload).toEqual({ tools: [] });
  });

  test("only the user brings it back, and then it is not suspended", async () => {
    const { n, ref } = await active();
    n.registry.suspend(ref, [NEW]);
    const back = () => n.registry.changeState(ref, "active", "system");
    refused(n, back, "registry.invalid_event");
    refused(
      n,
      () => n.log.append([stateEvent(ref, "active", { trust: "system" })]),
      "registry.invalid_event",
    );
    n.registry.changeState(ref, "active", "user");
    expect(n.registry.get(ref)?.state).toBe("active");
    expect(n.registry.suspension(ref)).toBeUndefined();
  });

  test("C-15 the system cannot activate a server for the first time either", async () => {
    const n = await setup();
    const ref = move(n, submit(n, server), "shadow");
    refused(n, () => n.registry.changeState(ref, "active", "system"), "registry.invalid_event");
    const other = move(n, submit(n), "shadow");
    n.registry.changeState(other, "active", "system");
    expect(n.registry.get(other)?.state).toBe("active");
  });

  test("a version that a newer one replaced is not suspended", async () => {
    const { n, ref } = await active();
    move(n, submit(n, { ...server, version: "2.0.0" }), "active");
    expect(n.registry.get(ref)?.state).toBe("deprecated");
    expect(n.registry.suspension(ref)).toBeUndefined();
  });
});
