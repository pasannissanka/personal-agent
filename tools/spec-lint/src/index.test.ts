import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { lintSpecs, PACKAGE_NAME, runCli } from "./index";

const REPO = fileURLToPath(new URL("../../../", import.meta.url));
const roots: string[] = [];
afterEach(() => {
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

const DATA_CLASS = { type: "string", enum: ["local_only", "pseudonymizable", "shareable"] };
const SPEC = {
  type: "object",
  properties: {
    name: { type: "string", "x-hn-data-class": "shareable" },
    nested: {
      type: "object",
      properties: { x: { type: "string", "x-hn-data-class": "local_only" } },
      "x-hn-data-class": "local_only",
    },
  },
};

function put(root: string, rel: string, body: unknown): void {
  const file = join(root, rel);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, typeof body === "string" ? body : JSON.stringify(body));
}

/** Minimal tree that lints clean. */
function tree(): string {
  const root = mkdtempSync(join(tmpdir(), "spec-lint-"));
  roots.push(root);
  put(root, "specs/dist/data-class.schema.json", DATA_CLASS);
  put(root, "specs/dist/thing.schema.json", SPEC);
  put(root, "specs/fixtures/thing/v0/valid/ok.json", { name: "a" });
  put(root, "specs/fixtures/thing/v0/invalid/bad.json", { name: 1 });
  put(root, "specs/fixtures/thing/v0/invalid/bad.expect.json", {
    code: "invalid_type",
    path: ["name"],
  });
  return root;
}

const rules = (root: string) => lintSpecs(root).map((v) => v.rule);

describe("@hn/tool-spec-lint", () => {
  it("exposes its package name", () => {
    expect(PACKAGE_NAME).toBe("@hn/tool-spec-lint");
  });

  it("lints a minimal valid tree clean", () => {
    expect(lintSpecs(tree())).toEqual([]);
  });

  it("C-04 every spec field declares a data class: missing or unknown value fires, naming the path", () => {
    const root = tree();
    put(root, "specs/dist/thing.schema.json", {
      type: "object",
      properties: { a: { type: "string" }, b: { type: "string", "x-hn-data-class": "secret" } },
    });
    const v = lintSpecs(root);
    expect(v.map((x) => x.rule)).toEqual(["data-class", "data-class"]);
    expect(v[0]?.file).toBe("specs/dist/thing.schema.json");
    expect(v[0]?.message).toContain("a");
    expect(v[1]?.message).toContain("b");
  });

  it("fixture-spec: a fixture dir without a spec fires; packs and tool-names are exempt", () => {
    const root = tree();
    put(root, "specs/fixtures/packs/p/pack.json", {});
    put(root, "specs/fixtures/tool-names/valid.json", []);
    expect(rules(root)).toEqual([]);
    put(root, "specs/fixtures/ghost/v0/valid/a.json", {});
    expect(rules(root)).toEqual(["fixture-spec"]);
  });

  it.each([
    ["a stray file", "specs/fixtures/thing/notes.md"],
    ["a non-version dir", "specs/fixtures/thing/latest/valid/a.json"],
    ["a leading-zero version", "specs/fixtures/thing/v01/valid/a.json"],
    ["an extra dir in a version", "specs/fixtures/thing/v0/other/a.json"],
  ])("fixture-layout: %s fires", (_n, rel) => {
    const root = tree();
    put(root, rel, "{}");
    expect(rules(root)).toContain("fixture-layout");
  });

  it("fixture-layout: an empty valid/ fires", () => {
    const root = tree();
    put(root, "specs/fixtures/thing/v1/valid/.keep", "");
    put(root, "specs/fixtures/thing/v1/invalid/x.json", {});
    put(root, "specs/fixtures/thing/v1/invalid/x.expect.json", {});
    expect(rules(root)).toContain("fixture-layout");
  });

  it("fixture-json: unparseable JSON fires", () => {
    const root = tree();
    put(root, "specs/fixtures/thing/v0/valid/broken.json", "{nope");
    expect(rules(root)).toEqual(["fixture-json"]);
  });

  it("expect-pair: missing sibling, orphan expect, and expect in valid/ fire", () => {
    const root = tree();
    put(root, "specs/fixtures/thing/v0/invalid/lonely.json", {});
    put(root, "specs/fixtures/thing/v0/invalid/orphan.expect.json", {});
    put(root, "specs/fixtures/thing/v0/valid/ok.expect.json", {});
    const v = lintSpecs(root).filter((x) => x.rule === "expect-pair");
    expect(v.map((x) => x.file)).toEqual([
      "specs/fixtures/thing/v0/invalid/lonely.json",
      "specs/fixtures/thing/v0/invalid/orphan.expect.json",
      "specs/fixtures/thing/v0/valid/ok.expect.json",
    ]);
  });

  it.each([
    "mail me at jane.doe@gmail.com",
    "see https://www.acme-corp.io/page",
    "http://192.0.2.1.nip.io/x",
  ])("synthetic-pii: %s fires", (text) => {
    const root = tree();
    put(root, "specs/fixtures/thing/v0/valid/pii.json", { note: text });
    expect(rules(root)).toEqual(["synthetic-pii"]);
  });

  it.each([
    "a@example.com",
    "a@mail.example.org",
    "a@host.test",
    "a@x.example",
    "a@x.invalid",
    "http://localhost:8080/x",
    "https://svc.example.net/y",
    "https://app.localhost/z",
    "pkg@1.0.0",
  ])("synthetic-pii: %s is allowed", (text) => {
    const root = tree();
    put(root, "specs/fixtures/thing/v0/valid/pii.json", { note: text });
    expect(rules(root)).toEqual([]);
  });

  it("sorts violations by file then rule", () => {
    const root = tree();
    put(root, "specs/fixtures/thing/v0/valid/z.json", "{bad");
    put(root, "specs/fixtures/thing/v0/invalid/a.json", { m: "x@gmail.com" });
    const v = lintSpecs(root);
    const keys = v.map((x) => `${x.file}\0${x.rule}`);
    expect(keys).toEqual([...keys].sort());
    expect(v.length).toBeGreaterThan(1);
  });

  // It compiles every spec, which takes over 5 s on a busy CI runner.
  it("lints the real repository clean", { timeout: 30_000 }, () => {
    expect(lintSpecs(REPO)).toEqual([]);
  });
});

describe("runCli", () => {
  it("prints ok with counts and exits 0", () => {
    const r = runCli([], tree());
    expect(r.code).toBe(0);
    expect(r.out).toEqual(["spec-lint: ok (1 specs, 3 fixtures)"]);
  });

  it("prints one line per violation and exits 1", () => {
    const root = tree();
    put(root, "specs/fixtures/thing/v0/valid/broken.json", "{nope");
    const r = runCli([], root);
    expect(r.code).toBe(1);
    expect(r.out).toHaveLength(1);
    expect(r.out[0]).toMatch(/^specs\/fixtures\/thing\/v0\/valid\/broken\.json: fixture-json: .+/);
  });
});
