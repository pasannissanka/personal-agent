import { listFixtureDirs, listFixtures, readFixtureJson } from "@hn/testkit";
import { describe, expect, it } from "vitest";
import { SPEC_IDS, validate } from "./index";

// TS side of the fixture conformance test (the Rust side is crates/hn-specs/tests/fixtures.rs).
const NON_SPEC = ["packs", "tool-names"];
const dirs = listFixtureDirs().filter((d) => !NON_SPEC.includes(d));
const isCase = (f: string) => f.endsWith(".json") && !f.endsWith(".expect.json");

function latest(id: string): string {
  const versions = listFixtureDirs(id).filter((v) => /^v\d+$/.test(v));
  return versions.sort((a, b) => Number(b.slice(1)) - Number(a.slice(1)))[0] ?? "";
}

interface Expect {
  code: string;
  path: (string | number)[];
}

describe("spec fixture conformance", () => {
  it("every fixture dir names a spec id", () => {
    expect(dirs.length).toBeGreaterThan(0);
    for (const d of dirs) expect(SPEC_IDS, d).toContain(d);
  });

  it("valid fixtures pass and invalid fixtures fail with the expected issue", () => {
    let checked = 0;
    let onDisk = 0;
    for (const id of dirs) {
      const v = latest(id);
      expect(v, id).not.toBe("");
      for (const f of listFixtures(`${id}/${v}/valid`).filter(isCase)) {
        onDisk++;
        const r = validate(id, readFixtureJson(`${id}/${v}/valid/${f}`));
        expect(r.ok, `${id}/${v}/valid/${f}`).toBe(true);
        checked++;
      }
      for (const f of listFixtures(`${id}/${v}/invalid`).filter(isCase)) {
        onDisk++;
        const where = `${id}/${v}/invalid/${f}`;
        const want = readFixtureJson<Expect>(where.replace(/\.json$/, ".expect.json"));
        const r = validate(id, readFixtureJson(where));
        expect(r.ok, where).toBe(false);
        if (!r.ok) {
          expect(
            r.issues.map((i) => ({ code: i.code, path: i.path })),
            where,
          ).toContainEqual({ code: want.code, path: want.path });
        }
        checked++;
      }
    }
    expect(onDisk).toBeGreaterThan(0);
    expect(checked).toBe(onDisk);
  });

  const toolNames = (file: "valid" | "invalid") =>
    readFixtureJson<{ name: string }[]>(`tool-names/${file}.json`).map((c) => c.name);

  it("accepts every valid tool-name fixture", () => {
    const names = toolNames("valid");
    expect(names.length).toBeGreaterThan(0);
    for (const n of names) expect(validate("tool-name", n).ok, JSON.stringify(n)).toBe(true);
  });

  it("rejects every invalid tool-name fixture at path []", () => {
    const names = toolNames("invalid");
    expect(names.length).toBeGreaterThan(0);
    for (const n of names) {
      const r = validate("tool-name", n);
      expect(r.ok, JSON.stringify(n)).toBe(false);
      if (!r.ok)
        expect(
          r.issues.map((i) => i.path),
          JSON.stringify(n),
        ).toContainEqual([]);
    }
  });
});
