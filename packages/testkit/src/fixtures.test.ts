import { describe, expect, it } from "vitest";
import { listFixtureDirs, listFixtures, readFixture, readFixtureJson, readRepoFile } from "./index";

describe("readFixture", () => {
  it("reads a file under specs/fixtures", () => {
    expect(readFixture("README.md")).toContain("# specs/fixtures");
  });

  it("reads the same bytes as readRepoFile with the specs/fixtures prefix", () => {
    expect(readFixture("README.md")).toBe(readRepoFile("specs/fixtures/README.md"));
  });

  it("accepts nested relative paths with either separator", () => {
    const forward = readFixture("tool-names/valid.json");
    expect(readFixture("tool-names\\valid.json")).toBe(forward);
  });

  it.each([
    "/etc/hosts",
    "\\Windows\\win.ini",
    "C:/Windows/win.ini",
    "c:\\Windows\\win.ini",
    "\\\\server\\share\\x",
  ])("refuses absolute path %j", (path) => {
    expect(() => readFixture(path)).toThrow(/absolute path refused/);
  });

  it.each([
    "..",
    "../README.md",
    "../../package.json",
    "tool-names/../../README.md",
    "tool-names/../tool-names/valid.json",
    "..\\README.md",
  ])("refuses '..' segment in %j", (path) => {
    expect(() => readFixture(path)).toThrow(/'\.\.' segment refused/);
  });

  it("refuses an empty path", () => {
    expect(() => readFixture("")).toThrow(/empty path/);
  });

  it("refuses a NUL byte", () => {
    expect(() => readFixture("README.md\0.json")).toThrow(/refused/);
  });

  it("surfaces a missing file as an error", () => {
    expect(() => readFixture("does-not-exist.test.json")).toThrow(/ENOENT/);
  });
});

describe("readFixtureJson", () => {
  it("parses JSON under specs/fixtures", () => {
    const data = readFixtureJson<unknown[]>("tool-names/invalid.json");
    expect(Array.isArray(data)).toBe(true);
    expect(data.length).toBeGreaterThan(0);
  });

  it("throws on non-JSON content", () => {
    expect(() => readFixtureJson("README.md")).toThrow(SyntaxError);
  });

  it("applies the same confinement as readFixture", () => {
    expect(() => readFixtureJson("../package.json")).toThrow(/'\.\.' segment refused/);
  });
});

describe("listFixtures", () => {
  it("lists the files directly under a fixtures directory, sorted", () => {
    expect(listFixtures("tool-names")).toEqual(["invalid.json", "valid.json"]);
  });

  it("omits subdirectories", () => {
    const top = listFixtures("packs/day-planner");
    expect(top).toContain("pack.json");
    expect(top).not.toContain("agents");
  });

  it("accepts either separator", () => {
    expect(listFixtures("packs\\day-planner")).toEqual(listFixtures("packs/day-planner"));
  });

  it.each(["", "/etc", "C:/Windows", "..", "tool-names/../.."])("refuses %j", (path) => {
    expect(() => listFixtures(path)).toThrow(/refused|empty path/);
  });

  it("surfaces a missing directory as an error", () => {
    expect(() => listFixtures("does-not-exist.test")).toThrow(/ENOENT/);
  });
});

describe("listFixtureDirs", () => {
  it("lists only subdirectories, sorted", () => {
    expect(listFixtureDirs("run-handle")).toEqual(["v0"]);
    expect(listFixtureDirs("packs")).toContain("day-planner");
  });

  it("with no argument lists the fixtures root", () => {
    const root = listFixtureDirs();
    expect(root).toContain("run-handle");
    expect(root).toContain("tool-names");
    expect(root).not.toContain("README.md");
    expect([...root].sort()).toEqual(root);
  });

  it.each(["", "/etc", "..", "run-handle/../.."])("refuses %j", (path) => {
    expect(() => listFixtureDirs(path)).toThrow(/refused|empty path/);
  });

  it("surfaces a missing directory as an error", () => {
    expect(() => listFixtureDirs("does-not-exist.test")).toThrow(/ENOENT/);
  });
});

describe("readRepoFile", () => {
  it("reads a file relative to the repo root", () => {
    expect(readRepoFile("docs/architecture/04-tools-permissions-hooks.md")).toContain(
      "## Core tools",
    );
  });

  it.each(["../outside.txt", "docs/../../outside.txt", "/etc/hosts", "D:\\x"])(
    "refuses %j",
    (path) => {
      expect(() => readRepoFile(path)).toThrow(/refused/);
    },
  );
});
