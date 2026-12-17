// Fixture-driven tests for .claude/hooks/*.mjs: feed recorded hook JSON on stdin, assert the exit code and
// the decision. The hooks run against fixtures/hooks/repo through CLAUDE_PROJECT_DIR, exactly as Claude Code
// would run them. Plus unit tests of the pure functions in hooks.ts.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import {
  currentPhase,
  guardBash,
  guardPath,
  scanTestMarkers,
  taskFromBranch,
  writeTargets,
} from "./hooks.ts";
import { fixture, REPO_ROOT } from "./testutil.ts";

interface HookCase {
  name: string;
  hook: "guard-paths" | "guard-bash" | "post-edit" | "stop-check" | "session-start";
  input?: unknown;
  raw?: string;
  expect: {
    code: number;
    stderr?: string;
    stdout?: string;
    decision?: "allow" | "ask";
    reason?: string;
    context?: string;
  };
}

const ROOT = fixture("hooks", "repo");
const cases = JSON.parse(readFileSync(fixture("hooks", "cases.json"), "utf8")) as HookCase[];

function runHook(hook: string, stdin: string) {
  return spawnSync(process.execPath, [join(REPO_ROOT, ".claude", "hooks", `${hook}.mjs`)], {
    input: stdin,
    encoding: "utf8",
    cwd: ROOT,
    env: { ...process.env, CLAUDE_PROJECT_DIR: ROOT },
    timeout: 20_000,
  });
}

describe("hook scripts (fixtures/hooks/cases.json)", () => {
  for (const c of cases) {
    it(`${c.hook}: ${c.name}`, () => {
      const stdin =
        c.raw ??
        // biome-ignore lint/suspicious/noTemplateCurlyInString: fixture placeholder, not a template
        JSON.stringify(c.input).replaceAll("${ROOT}", ROOT.replace(/\\/g, "/"));
      const r = runHook(c.hook, stdin);
      const detail = `stdout=${r.stdout}\nstderr=${r.stderr}`;
      assert.equal(r.status, c.expect.code, detail);
      if (c.expect.stderr) assert.ok(r.stderr.includes(c.expect.stderr), detail);
      if (c.expect.stdout !== undefined) assert.equal(r.stdout, c.expect.stdout, detail);
      const out = r.stdout.trim()
        ? (JSON.parse(r.stdout) as { hookSpecificOutput?: Record<string, string> })
        : {};
      const hso = out.hookSpecificOutput ?? {};
      if (c.expect.decision === "allow") assert.equal(r.stdout.trim(), "", detail);
      if (c.expect.decision === "ask") {
        assert.equal(hso.hookEventName, "PreToolUse", detail);
        assert.equal(hso.permissionDecision, "ask", detail);
      }
      if (c.expect.reason)
        assert.ok((hso.permissionDecisionReason ?? "").includes(c.expect.reason), detail);
      if (c.expect.context)
        assert.ok((hso.additionalContext ?? "").includes(c.expect.context), detail);
    });
  }
});

describe("hooks.ts", () => {
  it("guardPath denies generated paths with the regenerate command and allows .gitkeep", () => {
    const d = guardPath(ROOT, "specs/dist/x.json");
    assert.equal(d.decision, "deny");
    assert.match(d.reason, /pnpm specs:gen/);
    assert.equal(guardPath(ROOT, "specs/dist/.gitkeep").decision, "allow");
    assert.equal(guardPath(ROOT, "evals/cassettes/synthetic/a.json").decision, "allow");
    assert.equal(guardPath(ROOT, "evals/cassettes/live/a.json").decision, "deny");
  });

  it("guardBash finds write targets in redirections, tee, sed -i, mv and git rm", () => {
    assert.deepEqual(writeTargets("echo x > a.txt"), ["a.txt"]);
    assert.ok(writeTargets("cat x | tee b.txt").includes("b.txt"));
    assert.ok(writeTargets("sed -i 's/a/b/' c.txt").includes("c.txt"));
    assert.ok(writeTargets("mv d.txt e.txt").includes("e.txt"));
    assert.ok(writeTargets("git rm f.txt").includes("f.txt"));
    assert.deepEqual(writeTargets("ls 2>&1"), []);
    assert.equal(guardBash(ROOT, "rm -rf / ").decision, "deny");
    assert.equal(
      guardBash(ROOT, "git push --force-with-lease origin ws02/p1-03-x").decision,
      "allow",
    );
  });

  it("scanTestMarkers flags .only always and .skip without an issue reference", () => {
    assert.equal(scanTestMarkers("a.test.ts", "it.only('x', () => {})").length, 1);
    assert.equal(scanTestMarkers("a.test.ts", "it.skip('x', () => {})").length, 1);
    assert.equal(scanTestMarkers("a.test.ts", "// skip: #12\nit.skip('x', () => {})").length, 0);
    assert.equal(scanTestMarkers("a.ts", "it.only('x')").length, 0);
  });

  it("derives the task from the branch and the phase from STATUS.md", () => {
    assert.equal(taskFromBranch("ws02/p1-03-agent-loop"), "WS02-P1-03");
    assert.equal(taskFromBranch("main"), undefined);
    assert.equal(currentPhase("---\ncurrent_phase: P1\n---\n"), "P1");
    assert.equal(currentPhase("# Status\n\nCurrent phase: **P3** (clients)\n"), "P3");
  });
});
