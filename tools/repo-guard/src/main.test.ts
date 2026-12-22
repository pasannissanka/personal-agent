// CLI contract: exit 0 pass/skip, 1 violations, 2 usage; output names the check, the C-ID and the fix.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { describe, it } from "node:test";
import { COMMAND_NAMES } from "./commands.ts";
import { ALL, FIX, parseArgs, run } from "./main.ts";
import { fixture, PKG_ROOT, REPO_ROOT, tempRepo } from "./testutil.ts";

describe("repo-guard CLI", () => {
  it("has a fix hint for every check and runs every check in `all`", () => {
    for (const c of COMMAND_NAMES) if (c !== "all") assert.ok(FIX[c], c);
    assert.deepEqual([...ALL].sort(), COMMAND_NAMES.filter((c) => c !== "all").sort());
  });

  it("parses flags, aliases and positional files", () => {
    const o = parseArgs([
      "sensitive-paths",
      "--base",
      "abc",
      "--pr-body-file=body.md",
      "--strict",
      "a.ts",
    ]);
    assert.equal(o.command, "sensitive-paths");
    assert.equal(o.base, "abc");
    assert.equal(o.prBody, "body.md");
    assert.equal(o.strict, true);
    assert.deepEqual(o.files, ["a.ts"]);
  });

  it("exits 2 on an unknown command or option", () => {
    assert.equal(run(["nope"]).code, 2);
    assert.equal(run(["names", "--bogus"]).code, 2);
    assert.equal(run([]).code, 2);
    assert.equal(run(["--help"]).code, 0);
  });

  it("exits 1 with the C-ID and the fix command on a violation", () => {
    const out = run(["host-deps", "--root", fixture("host-deps", "bad")]);
    assert.equal(out.code, 1);
    assert.match(out.stdout, /repo-guard host-deps: FAIL/);
    assert.match(out.stdout, /\[C-05\]/);
    assert.match(out.stdout, /fix: add an entry/);
  });

  it("exits 0 on clean input", () => {
    assert.equal(run(["agents-sync", "--root", fixture("agents-sync", "good")]).code, 0);
    assert.equal(run(["names", "--root", fixture("names", "good")]).code, 0);
  });

  it("`all` skips checks whose inputs do not exist yet, and --strict fails them", () => {
    const t = tempRepo({ "README.md": "x\n" });
    try {
      const out = run(["all", "--root", t.root]);
      assert.match(out.stdout, /repo-guard names: skipped \(missing docs\/glossary\.md\)/);
      assert.match(out.stdout, /repo-guard constraints: skipped \(missing CONSTRAINTS\.md\)/);
      assert.match(
        out.stdout,
        /repo-guard agents-sync: FAIL/,
        "missing root AGENTS.md is a real violation",
      );
      const strict = run(["all", "--root", t.root, "--strict"]);
      assert.match(strict.stdout, /repo-guard names: FAIL/);
    } finally {
      t.cleanup();
    }
  });

  it("reads changed files from --files and enforces the PR body", () => {
    const root = fixture("sensitive-paths");
    const files = fixture("sensitive-paths", "changed-sensitive.txt");
    assert.equal(
      run([
        "sensitive-paths",
        "--root",
        root,
        "--files",
        files,
        "--pr-body",
        fixture("sensitive-paths", "pr-body-pass.md"),
      ]).code,
      0,
    );
    assert.equal(
      run([
        "sensitive-paths",
        "--root",
        root,
        "--files",
        files,
        "--pr-body",
        fixture("sensitive-paths", "pr-body-block.md"),
      ]).code,
      1,
    );
    assert.equal(
      run([
        "sensitive-paths",
        "--root",
        root,
        "--files",
        fixture("sensitive-paths", "changed-plain.txt"),
        "--pr-body",
        fixture("sensitive-paths", "pr-body-missing.md"),
      ]).code,
      0,
    );
  });

  it("fails every diff check when git cannot resolve --base", () => {
    for (const cmd of ["generated", "sensitive-paths", "prompt-guard"]) {
      const out = run([cmd, "--root", REPO_ROOT, "--base", "no-such-ref"]);
      assert.equal(out.code, 1, cmd);
      assert.match(out.stdout, /cannot resolve the base ref "no-such-ref"/);
    }
  });

  it("--json emits machine-readable results", () => {
    const out = run(["names", "--root", fixture("names", "bad"), "--json"]);
    const parsed = JSON.parse(out.stdout) as {
      ok: boolean;
      results: { check: string; findings: unknown[] }[];
    };
    assert.equal(parsed.ok, false);
    assert.equal(parsed.results[0]?.check, "names");
  });

  it("runs as a script under Node type stripping", () => {
    const r = spawnSync(
      process.execPath,
      [join(PKG_ROOT, "src", "main.ts"), "agents-sync", "--root", fixture("agents-sync", "bad")],
      { encoding: "utf8" },
    );
    assert.equal(r.status, 1, r.stderr);
    assert.match(r.stdout, /packages\/no-readme\/README\.md/);
  });
});
