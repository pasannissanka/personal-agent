// WS11-P0-03: every repo-guard command proves itself. It fails on its bad fixture, passes (without
// skipping) on its good fixture and on this repo, and CI runs it. A new command without a row fails.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { COMMAND_NAMES, type CommandName } from "./commands.ts";
import { run, USAGE } from "./main.ts";
import { fixture, REPO_ROOT } from "./testutil.ts";

interface Proof {
  /** CLI arguments that select the failing input. */
  bad: string[];
  /** CLI arguments that select the clean input. */
  good: string[];
  /** C-ID the failure must print; absent for checks that report none. */
  cid?: string;
}

const root = (...parts: string[]): string[] => ["--root", fixture(...parts)];
const tree = (name: string, cid?: string): Proof => ({
  bad: root(name, "bad"),
  good: root(name, "good"),
  ...(cid ? { cid } : {}),
});
const changedList = (side: string): string[] => [
  ...root("generated", side),
  "--files",
  fixture("generated", side, "changed.txt"),
];
const reviewed = (body: string): string[] => [
  ...root("sensitive-paths"),
  "--files",
  fixture("sensitive-paths", "changed-sensitive.txt"),
  "--pr-body",
  fixture("sensitive-paths", body),
];

const PROOFS: Partial<Record<CommandName, Proof>> = {
  names: tree("names"),
  "agents-sync": tree("agents-sync"),
  constraints: tree("constraints", "C-04"),
  generated: { bad: changedList("bad"), good: changedList("good"), cid: "C-18" },
  "sensitive-paths": {
    bad: reviewed("pr-body-missing.md"),
    good: reviewed("pr-body-pass.md"),
    cid: "C-05",
  },
  codeowners: tree("codeowners"),
  "host-deps": tree("host-deps", "C-05"),
  "fixture-refs": tree("fixture-refs", "C-24"),
  "adr-index": tree("adr-index"),
  "prompt-guard": tree("prompt-guard", "C-27"),
  "pii-scan": tree("pii-scan", "C-28"),
};

describe("fixture proof", () => {
  for (const cmd of COMMAND_NAMES) {
    if (cmd === "all") continue;
    const proof = (): Proof => {
      const p = PROOFS[cmd];
      assert.ok(p, `${cmd} has no bad/good fixture entry in PROOFS`);
      return p;
    };

    it(`${cmd}: exits 1 with findings on its bad fixture`, () => {
      const p = proof();
      const out = run([cmd, ...p.bad]);
      assert.equal(out.code, 1, out.stdout + out.stderr);
      assert.ok((out.results[0]?.findings.length ?? 0) > 0, out.stdout);
      assert.ok(out.stdout.includes(`repo-guard ${cmd}: FAIL`), out.stdout);
      if (p.cid) assert.ok(out.stdout.includes(p.cid), out.stdout);
    });

    it(`${cmd}: exits 0 without skipping on its good fixture`, () => {
      const out = run([cmd, ...proof().good]);
      assert.equal(out.code, 0, out.stdout + out.stderr);
      assert.equal(out.results[0]?.skipped, undefined, out.stdout);
    });

    it(`${cmd}: passes on this repo, not skipped and not a stub`, () => {
      const out = run([cmd, "--root", REPO_ROOT]);
      assert.equal(out.code, 0, out.stdout + out.stderr);
      assert.equal(out.results[0]?.skipped, undefined, out.stdout);
      assert.doesNotMatch(out.results[0]?.notes.join("\n") ?? "", /stub/i);
    });
  }

  it("help text no longer calls any check a stub", () => {
    assert.doesNotMatch(USAGE, /stub/i);
  });
});

describe("CI wiring", () => {
  const read = (rel: string): string => readFileSync(join(REPO_ROOT, rel), "utf8");
  const ci = read(".github/workflows/ci.yml").replace(/\r\n/g, "\n");
  /** Text of one job: from its two-space key to the next one. */
  const job = (name: string): string =>
    ci.split(/^ {2}(?=[\w-]+:\s*$)/m).find((b) => b.startsWith(`${name}:`)) ?? "";

  it("the guard job runs every check through `pnpm guard`", () => {
    assert.match(job("guard"), /^\s*run: pnpm guard\s*$/m);
    const pkg = JSON.parse(read("package.json")) as { scripts: Record<string, string> };
    assert.match(pkg.scripts.guard ?? "", /tools\/repo-guard\/src\/main\.ts all$/);
  });

  it("ci-ok always runs and needs the guard job", () => {
    assert.match(job("ci-ok"), /^ {4}if: always\(\)\s*$/m);
    assert.match(job("ci-ok"), /^ {4}needs: \[[^\]]*\bguard\b[^\]]*\]/m);
  });

  // GitHub reports a job that never got a runner as "abandoned", so only known good results may pass.
  it("ci-ok passes only when every needed job succeeded or was skipped", () => {
    const script = job("ci-ok").split(/^ {8}run: \|\n/m)[1] ?? "";
    assert.notEqual(script.trim(), "");
    const exitCode = (results: string): number | null =>
      spawnSync("bash", ["-e", "-c", script], { env: { ...process.env, RESULTS: results } }).status;
    const json = (...results: string[]): string => JSON.stringify(results, null, 2);
    assert.equal(exitCode(json("success", "skipped", "success")), 0);
    for (const bad of ["failure", "cancelled", "abandoned", "timed_out", "", "not success"]) {
      assert.equal(exitCode(json("success", bad, "skipped")), 1, `accepted "${bad}"`);
    }
    for (const bad of ["", "[]", "null"]) assert.equal(exitCode(bad), 1, `accepted ${bad}`);
  });

  for (const cmd of ["generated", "prompt-guard"]) {
    it(`the guard job runs ${cmd} against the PR base`, () => {
      assert.match(job("guard"), new RegExp(`main\\.ts ${cmd} --base[ =]["']?\\$`));
    });
  }
});
