import { describe, expect, it } from "vitest";
import { PERSONAS, persona } from "./index";

describe("personas", () => {
  it("C-28 synthetic personas use only reserved domains and fictional numbers", () => {
    expect(PERSONAS.length).toBeGreaterThanOrEqual(4);
    for (const p of PERSONAS) {
      const domain = p.email.split("@")[1] ?? "";
      expect(domain).toMatch(/(^|\.)example\.(com|org|net)$|\.test$/);
      expect(p.phone).toMatch(/^\+1-202-555-01\d\d$/);
      expect(p.id).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
      expect(Object.isFrozen(p)).toBe(true);
    }
    expect(new Set(PERSONAS.map((p) => p.id)).size).toBe(PERSONAS.length);
    expect(Object.isFrozen(PERSONAS)).toBe(true);
  });
  it("persona() looks up by id and throws on unknown", () => {
    const first = PERSONAS[0];
    expect(persona(first?.id ?? "")).toBe(first);
    expect(() => persona("nobody-here")).toThrow();
  });
  it("every persona has name, role and home", () => {
    for (const p of PERSONAS)
      for (const k of ["name", "role", "home"] as const) expect(p[k]).not.toBe("");
  });
});
