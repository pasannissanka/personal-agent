// C-27: prompt-guard. Static version and CHANGELOG rules, then diff rules in a throwaway git repo.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { after, before, describe, it } from "node:test";
import { checkPromptGuard } from "./checks/prompt-guard.ts";
import { run } from "./main.ts";
import { tempRepo } from "./testutil.ts";
import type { CheckResult } from "./types.ts";

const AGENT = "packs/core/agents/a.md";
const SYSTEM = "packs/core/system/s.md";
const HOME = "packs/core/HOME.md";
const LOG = "packs/core/CHANGELOG.md";
const PACK_AGENT = "specs/fixtures/packs/p/agents/p.md";
const ROUTING = "apps/host/config/model-routing.default.json";
const CASSETTE = "evals/cassettes/routing/c.json";
const HAND_WRITTEN = "evals/cassettes/synthetic/c.json";

const prompt = (version: string, status = "draft", body = "Body.", model = "small"): string =>
  `---\n\n# a comment\nname: a\nversion: ${version} # semver\nstatus: ${status}\nmodel: ${model}\n---\n\n${body}\n`;
const entry = (version: string): string =>
  `- ${version} · 2026-12-17 · change · why: test · eval: n/a (draft)`;
const changelog = (agent: string[] = ["0.1.0"]): string =>
  `# Log\n\n## agents/a.md\n\n${agent.map(entry).join("\n")}\n\n## system/s.md\n\n${entry("0.1.0")}\n\n## HOME.md (template)\n\n${entry("0.1.0")}\n`;

const BASE: Record<string, string> = {
  [AGENT]: prompt("0.1.0"),
  [SYSTEM]: prompt("0.1.0"),
  [HOME]: "<!--\nHOME template. status: draft · version: 0.1.0\n-->\n\n## Profile\n",
  [LOG]: changelog(),
  [PACK_AGENT]: prompt("0.1.0"),
  [ROUTING]: '{ "version": "0.1.0", "tiers": {} }\n',
};

const report = (r: CheckResult): string =>
  r.findings.map((f) => `${f.file ?? ""} ${f.message}`).join("\n");

function assertFinding(r: CheckResult, expected: RegExp): void {
  assert.equal(r.ok, false, `expected ${expected}`);
  assert.match(report(r), expected);
  assert.ok(r.findings.every((f) => f.cids?.includes("C-27")));
}

describe("C-27 prompt-guard static rules", () => {
  const check = (files: Record<string, string>): CheckResult => {
    const t = tempRepo({ ...BASE, ...files });
    try {
      return checkPromptGuard({ root: t.root });
    } finally {
      t.cleanup();
    }
  };

  it("passes on a consistent prompt surface", () => {
    const r = check({});
    assert.deepEqual(r.findings, [], report(r));
    assert.equal(r.skipped, undefined);
  });

  it("fails on a missing or non-semver version", () => {
    assertFinding(check({ [AGENT]: "---\nname: a\n---\nBody.\n" }), /agents\/a\.md/);
    assertFinding(check({ [SYSTEM]: prompt("one") }), /system\/s\.md/);
    assertFinding(check({ [HOME]: "<!-- status: draft -->\n" }), /HOME\.md/);
    assertFinding(check({ [PACK_AGENT]: "---\nname: p\n---\n" }), /agents\/p\.md/);
    assertFinding(check({ [ROUTING]: '{ "tiers": {} }\n' }), /model-routing/);
  });

  it("fails unless the first CHANGELOG entry has the file's version in the entry format", () => {
    assertFinding(check({ [LOG]: "# Log\n" }), /agents\/a\.md/);
    assertFinding(check({ [LOG]: changelog(["0.2.0", "0.1.0"]) }), /agents\/a\.md/);
    const noReason = changelog().replace(entry("0.1.0"), "- 0.1.0 · 2026-12-17 · change");
    assertFinding(check({ [LOG]: noReason }), /agents\/a\.md/);
  });

  it("fails when frontmatter names a model ID instead of a tier", () => {
    const r = check({ [AGENT]: prompt("0.1.0", "draft", "Body.", "vendor:model-9") });
    assertFinding(r, /agents\/a\.md.*model/i);
    const quoted = check({ [AGENT]: prompt("0.1.0", "draft", "Body.", '"small" # a tier') });
    assert.deepEqual(quoted.findings, [], report(quoted));
  });

  it("skips a repo with no prompt surface", () => {
    const t = tempRepo({ "README.md": "x\n" });
    try {
      assert.match(checkPromptGuard({ root: t.root }).skipped ?? "", /^missing /);
    } finally {
      t.cleanup();
    }
  });
});

describe("C-27 prompt-guard diff rules", () => {
  let repo: { root: string; cleanup: () => void };
  // A hook (pre-push) exports GIT_DIR and friends; they must not redirect the throwaway repo.
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_")),
  );
  const git = (...args: string[]): void => {
    const r = spawnSync("git", ["-C", repo.root, ...args], { encoding: "utf8", env });
    assert.equal(r.status, 0, r.stderr);
  };
  const commit = (message: string): void => {
    git("add", "-A");
    git("commit", "-q", "--no-gpg-sign", "-m", message);
  };
  /** Write files; `null` deletes one. */
  const write = (files: Record<string, string | null>): void => {
    for (const [rel, text] of Object.entries(files)) {
      if (text === null) {
        rmSync(join(repo.root, rel));
        continue;
      }
      mkdirSync(dirname(join(repo.root, rel)), { recursive: true });
      writeFileSync(join(repo.root, rel), text);
    }
  };
  /** Check an uncommitted edit on top of HEAD, then restore the tree. */
  const dirty = (files: Record<string, string | null>, only?: string[]): CheckResult => {
    write(files);
    try {
      return checkPromptGuard({ root: repo.root, ...(only ? { files: only } : {}) });
    } finally {
      git("reset", "-q", "--hard");
      git("clean", "-qfd");
    }
  };
  const passes = (r: CheckResult): void => assert.deepEqual(r.findings, [], report(r));
  const bumped = (status: string): Record<string, string> => ({
    [AGENT]: prompt("0.2.0", status, "New body."),
    [LOG]: changelog(["0.2.0", "0.1.0"]),
  });

  before(() => {
    repo = tempRepo({ ...BASE, [CASSETTE]: "{}\n" });
    git("init", "-q", "-b", "main");
    git("config", "user.name", "Test Persona");
    git("config", "user.email", "persona@example.com");
    git("config", "core.autocrlf", "false");
    git("config", "core.hooksPath", "no-hooks");
    commit("base");
  });
  after(() => repo.cleanup());

  it("fails when content changes without a version bump", () => {
    const edit = { [AGENT]: prompt("0.1.0", "draft", "New body.") };
    assertFinding(dirty(edit), /agents\/a\.md/);
    passes(dirty(edit, [SYSTEM]));
    assertFinding(dirty({ [ROUTING]: '{ "version": "0.1.0" }\n' }), /model-routing/);
    assertFinding(dirty({ [PACK_AGENT]: prompt("0.1.0", "draft", "New.") }), /agents\/p\.md/);
  });

  it("fails on a lowered version and accepts a new file", () => {
    const lower = { [AGENT]: prompt("0.0.9"), [LOG]: changelog(["0.0.9", "0.1.0"]) };
    assertFinding(dirty(lower), /agents\/a\.md/);
    passes(dirty({ "specs/fixtures/packs/q/agents/q.md": prompt("0.1.0") }));
  });

  it("needs a changed cassette unless the prompt is draft before and after", () => {
    passes(dirty(bumped("draft")));
    assertFinding(dirty(bumped("active")), /cassette/i);
    assertFinding(dirty({ ...bumped("active"), [HAND_WRITTEN]: "{}\n" }), /cassette/i);
    passes(dirty({ ...bumped("active"), [CASSETTE]: '{ "n": 1 }\n' }));
    assertFinding(dirty({ ...bumped("active"), [CASSETTE]: null }), /cassette/i);
  });

  it("applies the cassette rule to model routing and reference packs", () => {
    const routing = (version: string, status: string): Record<string, string> => ({
      [ROUTING]: JSON.stringify({ version, status, tiers: { small: "vendor:model-9" } }),
    });
    assertFinding(dirty(routing("0.2.0", "active")), /model-routing.*cassette/i);
    passes(dirty({ ...routing("0.2.0", "active"), [CASSETTE]: '{ "n": 1 }\n' }));
    const pack = { [PACK_AGENT]: prompt("0.2.0", "active") };
    assertFinding(dirty(pack), /agents\/p\.md.*cassette/i);
  });

  it("applies the rules to new, nested, deleted and renamed prompts", () => {
    const section = `\n## agents/sub/b.md\n\n${entry("0.1.0")}\n`;
    const nested = (status: string): Record<string, string> => ({
      "packs/core/agents/sub/b.md": prompt("0.1.0", status),
      [LOG]: changelog() + section,
    });
    passes(dirty(nested("draft")));
    assertFinding(dirty(nested("active")), /agents\/sub\/b\.md.*cassette/i);
    passes(dirty({ [AGENT]: null }));

    write({ ...bumped("active") });
    commit("active prompt");
    try {
      assertFinding(dirty({ [AGENT]: null }), /agents\/a\.md.*cassette/i);
      const renamed = dirty({ ...nested("draft"), [AGENT]: null });
      assertFinding(renamed, /agents\/a\.md.*cassette/i);
    } finally {
      git("reset", "-q", "--hard", "HEAD~1");
    }
  });

  it("diffs from the merge-base of --base and HEAD", () => {
    git("checkout", "-q", "-b", "side");
    write({ [ROUTING]: '{ "version": "0.2.0" }\n' });
    commit("side moves on");
    git("checkout", "-q", "main");
    passes(checkPromptGuard({ root: repo.root, base: "side" }));
    write({ [AGENT]: prompt("0.1.0", "draft", "Committed edit.") });
    commit("unbumped edit");
    passes(checkPromptGuard({ root: repo.root }));
    assertFinding(checkPromptGuard({ root: repo.root, base: "HEAD~1" }), /agents\/a\.md/);
  });

  it("fails through the CLI when git cannot resolve the base ref", () => {
    const out = run(["prompt-guard", "--root", repo.root, "--base", "no-such-ref"]);
    assert.equal(out.code, 1, out.stdout + out.stderr);
    assert.match(out.stdout, /repo-guard prompt-guard: FAIL/);
    assert.match(out.stdout, /no-such-ref/);
    assert.match(out.stdout, /C-27/);
  });
});
