import { CORE_ENTITIES } from "@hn/spec-schema";
import { describe, expect, it } from "vitest";
import { CORE_ENTITY_TYPES, FakeClock, makeDataset, makeEntity, PERSONAS } from "./index";

const ULID = /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/;
// biome-ignore lint/suspicious/noExplicitAny: rows are read field by field after the Zod check above them
type Row = Record<string, any>;
const make = (t: (typeof CORE_ENTITY_TYPES)[number], o?: Parameters<typeof makeEntity>[1]) =>
  makeEntity(t, o) as Row;

describe("makeEntity", () => {
  it("CORE_ENTITY_TYPES is the sorted CORE_ENTITIES keys", () => {
    expect([...CORE_ENTITY_TYPES]).toEqual(Object.keys(CORE_ENTITIES).sort());
  });
  it.each(CORE_ENTITY_TYPES)("%s is valid by construction with ULID id and clock stamps", (t) => {
    const clock = new FakeClock("2026-05-05T05:05:05.000Z");
    const e = make(t, { seed: 1, clock });
    expect(CORE_ENTITIES[t].safeParse(e).success).toBe(true);
    expect(e.id).toMatch(ULID);
    expect(e.created_at).toBe(clock.iso());
    expect(e.updated_at).toBe(clock.iso());
  });
  it.each(CORE_ENTITY_TYPES)("%s: same seed is byte-identical, different seed differs", (t) => {
    const a = JSON.stringify(makeEntity(t, { seed: "s" }));
    expect(JSON.stringify(makeEntity(t, { seed: "s" }))).toBe(a);
    expect(make(t, { seed: "s" }).id).not.toBe(make(t, { seed: "t" }).id);
  });
  it("applies overrides and re-validates, naming the type", () => {
    expect(make("task", { seed: 1, overrides: { title: "Pay rent" } }).title).toBe("Pay rent");
    expect(() => makeEntity("task", { seed: 1, overrides: { priority: 9 } })).toThrow(/task/);
  });
  it("document and transaction rows are local_only", () => {
    for (const t of ["document", "transaction"] as const)
      expect(make(t, { seed: 2 }).data_class).toBe("local_only");
  });
  it("person names and email handles come from PERSONAS", () => {
    for (let seed = 0; seed < 20; seed++) {
      const p = make("person", { seed });
      const hit = PERSONAS.find((x) => x.name === p.names[0]);
      expect(hit).toBeDefined();
      for (const h of (p.handles ?? []).filter((h: Row) => h.kind === "email"))
        expect(h.value).toBe(hit?.email);
    }
  });
});

describe("makeDataset", () => {
  it("has perType (default 2) valid entities of every type", () => {
    const ds = makeDataset("s");
    for (const t of CORE_ENTITY_TYPES) {
      expect(ds[t]).toHaveLength(2);
      for (const e of ds[t]) expect(CORE_ENTITIES[t].safeParse(e).success).toBe(true);
    }
    expect(makeDataset("s", { perType: 3 }).task).toHaveLength(3);
  });
  it("same seed gives byte-identical dataset", () => {
    const mk = () => JSON.stringify(makeDataset("s", { clock: new FakeClock() }));
    expect(mk()).toBe(mk());
    expect(JSON.stringify(makeDataset("s"))).not.toBe(JSON.stringify(makeDataset("t")));
  });
  it("refs resolve to present entities of the right type", () => {
    const ds = makeDataset("refs") as Record<string, Row[]>;
    const ids = new Map<string, string>();
    for (const [t, rows] of Object.entries(ds)) for (const r of rows) ids.set(r.id, t);
    const ok = (r: Row) => expect(ids.get(r.id)).toBe(r.type);
    for (const e of ds.calendar_event ?? []) for (const p of e.participants) ok(p.person_ref);
    for (const t of ds.trip ?? [])
      for (const l of t.legs) {
        ok(l.from_ref);
        ok(l.to_ref);
      }
  });
  it("contains no email domain outside reserved ones", () => {
    const json = JSON.stringify(makeDataset("pii"));
    for (const m of json.matchAll(/@([A-Za-z0-9.-]+)/g))
      expect(m[1]).toMatch(/(^|\.)example\.(com|org|net)$|\.test$/);
  });
});
