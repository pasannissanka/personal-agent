import { describe, expect, it } from "vitest";
import { FakeClock } from "./index";

describe("FakeClock", () => {
  it("defaults to 2026-01-01T00:00:00.000Z and is stable without advance", () => {
    const c = new FakeClock();
    expect(c.iso()).toBe("2026-01-01T00:00:00.000Z");
    expect(c.now()).toBe(Date.parse("2026-01-01T00:00:00.000Z"));
    expect(c.now()).toBe(c.now());
  });
  it("accepts string or epoch-ms start and renders UTC", () => {
    expect(new FakeClock(1000).iso()).toBe("1970-01-01T00:00:01.000Z");
    expect(new FakeClock("2026-03-01T10:00:00+02:00").iso()).toBe("2026-03-01T08:00:00.000Z");
  });
  it("advance moves time and chains", () => {
    const c = new FakeClock(0);
    expect(c.advance(1500).advance(500)).toBe(c);
    expect(c.now()).toBe(2000);
  });
  it.each([-1, Number.NaN, Number.POSITIVE_INFINITY])("advance(%s) throws RangeError", (ms) => {
    expect(() => new FakeClock(0).advance(ms)).toThrow(RangeError);
  });
  it("set moves forward but never backwards", () => {
    const c = new FakeClock(1000);
    expect(c.set(5000).now()).toBe(5000);
    expect(c.set("1970-01-01T00:00:10.000Z").now()).toBe(10000);
    expect(() => c.set(9999)).toThrow(RangeError);
  });
  it("invalid start throws RangeError", () => {
    expect(() => new FakeClock("not a date")).toThrow(RangeError);
  });
});
