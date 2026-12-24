import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { SUITE_IDS } from "./index";
import { loadSuites } from "./suites";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function tree(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "hn-evals-"));
  roots.push(root);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

const base = { id: "r-1", suite: "routing", synthetic: true, tags: ["t"], input: {}, expect: {} };
// JSON.stringify drops keys set to undefined, which is how a field is left out.
const line = (patch: Record<string, unknown> = {}) => JSON.stringify({ ...base, ...patch });
const CASES = "suites/routing/a.jsonl";

describe("loadSuites", () => {
  it.each(["../r-1", "a/b", "r 1", "r\n1", ""])(
    "refuses the case id %j, which names a file",
    (id) => {
      expect(() => loadSuites(tree({ [CASES]: line({ id }) }))).toThrow(/line 1/);
    },
  );

  it.each([
    "suites/routing/cases.json",
    "suites/routing/CASES.JSONL",
    "cassettes/synthetic/bad.json",
  ])("refuses %s, which nothing would read", (path) => {
    expect(() => loadSuites(tree({ [path]: line() }))).toThrow(path.split("/").at(-1));
  });

  it("returns every suite in order with its cases and cassettes", () => {
    const root = tree({
      [CASES]: `${line()}\n\n  \n${line({ id: "r-2" })}\n`,
      "cassettes/routing/one.json": "{}",
      "cassettes/merge/.gitkeep": "",
      "cassettes/synthetic/.gitkeep": "",
      "suites/routing/README.md": "not a case",
    });
    const suites = loadSuites(root);
    expect(suites.map((s) => s.id)).toEqual([...SUITE_IDS]);
    expect(suites[0]?.cases.map((c) => c.id)).toEqual(["r-1", "r-2"]);
    expect(suites[0]?.cassettes).toEqual(["one.json"]);
    for (const suite of suites.slice(1)) {
      expect(suite).toEqual({ id: suite.id, cases: [], cassettes: [] });
    }
  });

  it("treats retrieval corpus and qrels as data, not cases", () => {
    const root = tree({
      "suites/retrieval/corpus.jsonl": '{"id":"chunk_01EXAMPLE0001"}\n',
      "suites/retrieval/qrels.jsonl": '{"queryId":"q-1"}\n',
      "suites/retrieval/queries.jsonl": line({ suite: "retrieval", id: "q-1" }),
    });
    const retrieval = loadSuites(root).find((s) => s.id === "retrieval");
    expect(retrieval?.cases.map((c) => c.id)).toEqual(["q-1"]);
  });

  it.each([
    ["invalid JSON", "{SENTINEL"],
    ["a non-object", '["SENTINEL"]'],
    ["null", "null"],
    ["a missing id", line({ id: undefined, notes: "SENTINEL" })],
    ["an empty id", line({ id: "", notes: "SENTINEL" })],
    ["the wrong suite", line({ id: "r-2", suite: "merge", notes: "SENTINEL" })],
    ["no synthetic flag (C-28)", line({ id: "r-2", synthetic: undefined, notes: "SENTINEL" })],
    ["synthetic not true (C-28)", line({ id: "r-2", synthetic: "true", notes: "SENTINEL" })],
    ["tags that are not strings", line({ id: "r-2", tags: [1], notes: "SENTINEL" })],
    ["a missing input", line({ id: "r-2", input: undefined, notes: "SENTINEL" })],
    ["a missing expect", line({ id: "r-2", expect: undefined, notes: "SENTINEL" })],
    ["a duplicate id", line({ notes: "SENTINEL" })],
  ])("names file and line, never the text (C-26), for %s", (_name, bad) => {
    const root = tree({ [CASES]: `${line()}\n${bad}\n` });
    let message = "";
    try {
      loadSuites(root);
    } catch (error) {
      message = String(error);
    }
    expect(message).toContain("a.jsonl");
    expect(message).toMatch(/\b2\b/);
    expect(message).not.toContain("SENTINEL");
  });

  it("rejects a duplicate id across two files of a suite", () => {
    const root = tree({ [CASES]: line(), "suites/routing/b.jsonl": line() });
    expect(() => loadSuites(root)).toThrow(/b\.jsonl/);
  });

  it.each(["corpus", "qrels"])("requires each %s line to be a JSON object", (name) => {
    const root = tree({ [`suites/retrieval/${name}.jsonl`]: "{}\n[1]\n" });
    expect(() => loadSuites(root)).toThrow(new RegExp(`${name}\\.jsonl.*\\b2\\b`));
  });

  it.each(["suites/routnig/a.jsonl", "cassettes/routnig/one.json"])(
    "rejects the unknown folder of %s",
    (path) => {
      expect(() => loadSuites(tree({ [path]: "" }))).toThrow(/routnig/);
    },
  );
});
