import { describe, expect, it } from "vitest";
import { Redacted, redact } from "./index";

declare const structuredClone: <T>(value: T) => T;

const SECRET = "canary-secret-7f3a9c"; // gitleaks:allow (made-up test value)
const INSPECT = Symbol.for("nodejs.util.inspect.custom");

describe("Redacted<T>", () => {
  it("returns the value only through reveal()", () => {
    const value = { token: SECRET };
    expect(redact(value)).toBeInstanceOf(Redacted);
    expect(redact(value).reveal()).toBe(value);
  });

  it("renders as [redacted] in every string and JSON conversion", () => {
    const secret = redact(SECRET);
    const inspectable = secret as unknown as { [INSPECT]: () => string };
    expect(secret.toString()).toBe("[redacted]");
    expect(secret.toJSON()).toBe("[redacted]");
    expect(String(secret)).toBe("[redacted]");
    expect(`${secret}`).toBe("[redacted]");
    expect(inspectable[INSPECT]()).toBe("[redacted]");
    expect(JSON.stringify({ a: [secret] })).toBe('{"a":["[redacted]"]}');
  });

  it("does not expose the value to reflection, spread or structuredClone", () => {
    const secret = redact(SECRET);
    expect(Object.keys(secret)).toEqual([]);
    expect(Reflect.ownKeys(secret)).toEqual([]);
    expect(JSON.stringify({ ...secret })).toBe("{}");
    expect(JSON.stringify(structuredClone(secret))).not.toContain(SECRET);
  });
});
