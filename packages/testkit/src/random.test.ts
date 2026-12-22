import { describe, expect, it } from "vitest";
import { createRng, FakeClock, ulid } from "./index";

const seq = (r: ReturnType<typeof createRng>, n = 100) => Array.from({ length: n }, () => r.next());

describe("createRng", () => {
  it("same seed gives identical sequence; different seeds differ", () => {
    expect(seq(createRng("a"))).toEqual(seq(createRng("a")));
    expect(seq(createRng(1))).toEqual(seq(createRng(1)));
    expect(seq(createRng("a"))).not.toEqual(seq(createRng("b")));
  });
  it("next is in [0,1)", () => {
    for (const v of seq(createRng(7), 1000)) expect(v >= 0 && v < 1).toBe(true);
  });
  it("int respects inclusive integer bounds", () => {
    const r = createRng(3);
    const seen = new Set<number>();
    for (let i = 0; i < 1000; i++) {
      const v = r.int(2, 5);
      expect(Number.isInteger(v) && v >= 2 && v <= 5).toBe(true);
      seen.add(v);
    }
    expect(seen.size).toBe(4);
  });
  it("pick returns an element and throws on empty", () => {
    expect(["x", "y"]).toContain(createRng(1).pick(["x", "y"]));
    expect(() => createRng(1).pick([])).toThrow();
  });
  it("fork is deterministic per label, distinct across labels, and leaves the parent alone", () => {
    const a = createRng("p");
    const b = createRng("p");
    const f1 = seq(a.fork("x"));
    expect(seq(createRng("p").fork("x"))).toEqual(f1);
    expect(seq(createRng("p").fork("y"))).not.toEqual(f1);
    expect(seq(a)).toEqual(seq(b));
  });
});

describe("ulid", () => {
  const RE = /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/;
  it("is well formed and deterministic", () => {
    const c = new FakeClock();
    const id = ulid(createRng("u"), c);
    expect(id).toMatch(RE);
    expect(ulid(createRng("u"), c)).toBe(id);
  });
  it("sorts by clock time", () => {
    const c = new FakeClock();
    const r = createRng("u");
    const early = ulid(r, c);
    c.advance(1);
    const late = ulid(r, c);
    expect(late.slice(0, 10) > early.slice(0, 10)).toBe(true);
    expect(late > early).toBe(true);
  });
});
