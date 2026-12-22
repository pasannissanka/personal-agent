// Every check fires on its fixture violations and passes on clean input (ADR-0031: a guard without a
// failing fixture proves nothing). Fixtures live in tools/repo-guard/fixtures/<check>/{good,bad}.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { checkAdrIndex, listAdrs, parseAdr, renderIndex } from "./checks/adr-index.ts";
import { checkAgentsSync } from "./checks/agents-sync.ts";
import { existingOwner, renderCodeowners, runCodeowners } from "./checks/codeowners.ts";
import {
  checkConstraints,
  checkConstraintsText,
  ciJobs,
  depcruiseRules,
} from "./checks/constraints.ts";
import { checkFixtureRefs } from "./checks/fixture-refs.ts";
import { checkGeneratedFiles } from "./checks/generated.ts";
import { checkHostDeps } from "./checks/host-deps.ts";
import { checkNames, parseRetired, scanText } from "./checks/names.ts";
import { checkSensitivePaths, evaluate } from "./checks/sensitive-paths.ts";
import { parseSensitive } from "./policy.ts";
import { fixture, tempRepo } from "./testutil.ts";
import type { CheckResult } from "./types.ts";

const messages = (r: CheckResult): string =>
  r.findings.map((f) => `${f.file ?? ""}:${f.line ?? ""} ${f.message}`).join("\n");

describe("names", () => {
  it("fires on retired names, case-insensitive by default and case-sensitive when marked", () => {
    const r = checkNames({ root: fixture("names", "bad") });
    assert.equal(r.ok, false);
    const m = messages(r);
    assert.match(m, /README\.md:3 retired name \/\\boldhost\\b\/; use hostd/);
    assert.match(m, /src\/notes\.txt:1 .*OldSpec/);
    assert.match(m, /src\/notes\.txt:2 .*pipe-name/);
    const files = r.findings.map((f) => f.file);
    assert.ok(!files.some((f) => f?.startsWith("docs/adr/")), "docs/adr/** is exempt");
    assert.ok(!files.includes("docs/glossary.md"), "the glossary itself is exempt");
  });

  it("passes on clean input, honouring allow blocks, exempt paths and case-sensitive rows", () => {
    const r = checkNames({ root: fixture("names", "good") });
    assert.deepEqual(r.findings, [], messages(r));
    assert.equal(r.ok, true);
  });

  it("parses backticked patterns with escaped pipes and the (case-sensitive) marker", () => {
    const g = parseRetired(
      "## Retired names\n\n| Retired | Use instead | Pattern |\n|---|---|---|\n| X | y (case-sensitive) | `\\bX\\b` |\n| a | b | `a\\|z` |\n",
    );
    assert.equal(g.length, 2);
    assert.equal(g[0]?.re.flags.includes("i"), false);
    assert.equal(g[0]?.replacement, "y");
    assert.equal(g[1]?.re.flags.includes("i"), true);
    assert.equal(scanText("f", "lower x is fine\nX is not", g).length, 1);
    assert.equal(scanText("f", "z", g).length, 1);
  });

  it("reports a glossary without the Retired names table as a failure", () => {
    const t = tempRepo({ "docs/glossary.md": "# Glossary\n" });
    try {
      const r = checkNames({ root: t.root });
      assert.equal(r.ok, false);
      assert.match(messages(r), /Retired names/);
    } finally {
      t.cleanup();
    }
  });

  it("skips when the glossary does not exist yet, and fails with --strict", () => {
    const t = tempRepo({ "README.md": "x\n" });
    try {
      const r = checkNames({ root: t.root });
      assert.equal(r.ok, true);
      assert.equal(r.skipped, "missing docs/glossary.md");
      assert.equal(checkNames({ root: t.root, strict: true }).ok, false);
    } finally {
      t.cleanup();
    }
  });
});

describe("agents-sync", () => {
  it("fires on missing README/CLAUDE, long AGENTS.md and a CLAUDE.md that is not exactly @AGENTS.md", () => {
    const r = checkAgentsSync({ root: fixture("agents-sync", "bad") });
    const m = messages(r);
    assert.equal(r.ok, false);
    assert.match(m, /packages\/no-readme\/README\.md:.* missing README\.md/);
    assert.match(m, /packages\/long-agents\/AGENTS\.md:.* 41 lines \(max 40\)/);
    assert.match(m, /packages\/wrong-claude\/CLAUDE\.md:.* exactly "@AGENTS\.md"/);
    assert.match(m, /packages\/no-claude\/CLAUDE\.md:.* missing CLAUDE\.md/);
    assert.match(
      m,
      /packages\/unfilled\/AGENTS\.md:1 unfilled template placeholder \{\{purpose\}\}/,
    );
    assert.equal(r.findings.length, 5, m);
  });

  it("passes on clean input (apps, packages, crates, tools, packs, specs, evals, e2e)", () => {
    const r = checkAgentsSync({ root: fixture("agents-sync", "good") });
    assert.deepEqual(r.findings, [], messages(r));
    assert.match(r.notes.join(), /8 workspace dirs/);
  });
});

describe("sensitive-paths", () => {
  const root = fixture("sensitive-paths");
  const changed = ["crates/hn-jail/src/lib.rs", "apps/host/deps.allowlist.json", "README.md"];
  const run = (body?: string) =>
    checkSensitivePaths({
      root,
      files: changed,
      ...(body ? { prBody: fixture("sensitive-paths", body) } : {}),
    });

  it("passes with a filled Security review naming every C-ID and one verdict", () => {
    const r = run("pr-body-pass.md");
    assert.deepEqual(r.findings, [], messages(r));
  });

  it("fires when the block is missing (a commented-out block does not count)", () => {
    assert.match(messages(run("pr-body-missing.md")), /needs a filled "### Security review" block/);
  });

  it("fires when a C-ID is not named", () => {
    assert.match(
      messages(run("pr-body-missing-cid.md")),
      /does not name C-05, C-08|does not name C-08, C-05/,
    );
  });

  it("fires on BLOCK and on more than one verdict", () => {
    assert.match(messages(run("pr-body-block.md")), /BLOCK/);
    assert.match(messages(run("pr-body-two-verdicts.md")), /exactly one verdict/);
  });

  it("only reminds (passes) without a PR body, unless --strict", () => {
    const r = run();
    assert.equal(r.ok, true);
    assert.match(r.notes.join("\n"), /Security review/);
    assert.equal(checkSensitivePaths({ root, files: changed, strict: true }).ok, false);
  });

  it("passes when no sensitive path changed", () => {
    const entries = parseSensitive("crates/hn-jail/**  # C-07\n");
    assert.deepEqual(evaluate(entries, ["README.md"], undefined).findings, []);
  });

  it("skips when .github/sensitive-paths.txt does not exist yet", () => {
    const t = tempRepo({ "README.md": "x\n" });
    try {
      assert.equal(
        checkSensitivePaths({ root: t.root, files: ["README.md"] }).skipped,
        "missing .github/sensitive-paths.txt",
      );
    } finally {
      t.cleanup();
    }
  });
});

describe("fixture-refs", () => {
  it("fires on code and config outside tools/repo-guard that reference repo-guard/fixtures", () => {
    const r = checkFixtureRefs({ root: fixture("fixture-refs", "bad") });
    assert.equal(r.ok, false);
    const m = messages(r);
    assert.match(m, /apps\/host\/src\/leak\.ts:2 references tools\/repo-guard\/fixtures/);
    assert.match(m, /packages\/log\/package\.json:5 references/, "backslash paths count too");
    assert.equal(r.findings.length, 2, m);
    assert.ok(r.findings.every((f) => f.cids?.includes("C-24")));
  });

  it("passes on repo-guard's own files, prose and the configs that exclude the tree", () => {
    const r = checkFixtureRefs({ root: fixture("fixture-refs", "good") });
    assert.deepEqual(r.findings, [], messages(r));
    assert.match(r.notes.join(" "), /[1-9]\d* files scanned/, "the good fixture is not vacuous");
  });

  it("checks only the given files when a list is passed", () => {
    const root = fixture("fixture-refs", "bad");
    assert.equal(
      checkFixtureRefs({ root, files: ["packages/log/package.json"] }).findings.length,
      1,
    );
  });
});

describe("host-deps", () => {
  it("fires on forbidden, unlisted and off-range deps, and on allowlist entries without reason or a valid ADR", () => {
    const r = checkHostDeps({ root: fixture("host-deps", "bad") });
    const m = messages(r);
    assert.match(m, /dependencies\.@hn\/llm is forbidden in the host/);
    assert.match(m, /dependencies\.@openai\/agents is forbidden/);
    assert.match(m, /left-pad is not in apps\/host\/deps\.allowlist\.json/);
    assert.match(
      m,
      /@modelcontextprotocol\/sdk@\^0\.9\.0 differs from allowlisted range \^1\.0\.0/,
    );
    assert.match(m, /@modelcontextprotocol\/sdk has no reason/);
    assert.match(m, /adr "6"/);
    assert.match(m, /ai can never be allowlisted/);
    assert.ok(r.findings.every((f) => f.file !== undefined));
  });

  it("passes on clean input (workspace and catalog specs are fine)", () => {
    const r = checkHostDeps({ root: fixture("host-deps", "good") });
    assert.deepEqual(r.findings, [], messages(r));
  });

  it("skips when apps/host does not exist yet", () => {
    const t = tempRepo({ "README.md": "x\n" });
    try {
      assert.match(
        checkHostDeps({ root: t.root }).skipped ?? "",
        /missing apps\/host\/package\.json/,
      );
    } finally {
      t.cleanup();
    }
  });
});

describe("constraints", () => {
  it("fires on gaps, duplicates, missing fields, bad status, title drift and unknown enforcers", () => {
    const r = checkConstraints({ root: fixture("constraints", "bad") });
    const m = messages(r);
    assert.match(m, /missing C-02/);
    assert.match(m, /duplicate C-03/);
    assert.match(m, /C-04 cites depcruise rule "C-04-does-not-exist"/);
    assert.match(m, /C-04 cites "repo-guard no-such-command"/);
    assert.match(m, /C-06 status "maybe"/);
    assert.match(m, /C-07 index title/);
    assert.match(m, /C-08 has no "Why" field/);
    assert.match(m, /C-08 has no "Enforced by" field/);
    assert.match(m, /rule "C-99-orphan-rule" names C-99/);
  });

  it("passes on clean input, resolving template and wildcard depcruise rules", () => {
    const r = checkConstraints({ root: fixture("constraints", "good") });
    assert.deepEqual(r.findings, [], messages(r));
  });

  it("reads template-literal rule names as prefixes", () => {
    const rules = depcruiseRules(
      // biome-ignore lint/suspicious/noTemplateCurlyInString: this is dependency-cruiser source text
      "{ name: `C-24-allowed-deps-${dir.replace(/\\//g, '-')}` }, { name: 'C-05-x' }",
    );
    assert.ok(rules.names.has("C-05-x"));
    assert.ok(rules.patterns.some((p) => p.test("C-24-allowed-deps-apps-host")));
  });

  it("resolves ci jobs, biome rules, hooks and config files when those inputs exist", () => {
    const text = [
      "### C-01 — one",
      "- **Rule:** r",
      "- **Why:** w",
      "- **Enforced by:**",
      "  - ci `guard`",
      "  - ci `nope`",
      "  - biome `noConsole`",
      "  - hook `guard-paths.mjs`",
      "  - config `missing.toml`",
      "- **Status:** `enforced`",
      "- **Sensitive paths:** none",
    ].join("\n");
    const { findings } = checkConstraintsText(text, {
      depcruise: "",
      ciYaml: "on: push\njobs:\n  guard:\n    runs-on: x\n  ci-ok:\n    runs-on: x\n",
      biome: '{ "linter": {} }',
      fileExists: (rel) => rel === ".claude/hooks/guard-paths.mjs",
    });
    const m = findings.map((f) => f.message).join("\n");
    assert.match(m, /ci job "nope"/);
    assert.doesNotMatch(m, /ci job "guard"/);
    assert.match(m, /biome rule noConsole/);
    assert.doesNotMatch(m, /guard-paths\.mjs/);
    assert.match(m, /config missing\.toml/);
    assert.deepEqual([...ciJobs("jobs:\n  a:\n    x: 1\n  b: # c\nother:\n  c:\n")], ["a", "b"]);
  });

  it("skips when CONSTRAINTS.md does not exist yet", () => {
    const t = tempRepo({ "README.md": "x\n" });
    try {
      assert.equal(checkConstraints({ root: t.root }).skipped, "missing CONSTRAINTS.md");
    } finally {
      t.cleanup();
    }
  });
});

describe("generated", () => {
  it("fires when generated output changes without its source (C-18)", () => {
    const f = checkGeneratedFiles(["specs/dist/agent.schema.json", "README.md"]);
    assert.equal(f.length, 1);
    assert.deepEqual(f[0]?.cids, ["C-18"]);
  });

  it("passes when the source changed too, or only a .gitkeep changed", () => {
    assert.deepEqual(
      checkGeneratedFiles(["specs/dist/a.json", "packages/spec-schema/src/agent.ts"]),
      [],
    );
    assert.deepEqual(checkGeneratedFiles(["specs/dist/.gitkeep"]), []);
  });

  it("passes when the generator changed (tools/codegen), which specs:check then proves", () => {
    assert.deepEqual(
      checkGeneratedFiles([
        "crates/hn-specs/src/generated/mod.rs",
        "tools/codegen/rust/src/main.rs",
      ]),
      [],
    );
    assert.equal(
      checkGeneratedFiles(["crates/hn-specs/src/generated/mod.rs", "tools/repo-guard/x.ts"]).length,
      1,
    );
    // Generator docs are not a source.
    assert.equal(checkGeneratedFiles(["specs/dist/a.json", "tools/codegen/README.md"]).length, 1);
  });
});

describe("adr-index", () => {
  const adr = (status: string, title: string) =>
    `---\nstatus: ${status}\ndate: 2026-12-17\n---\n\n# ADR-0001: ${title}\n`;

  it("fires on a missing row, a stale status and a bad status word", () => {
    const t = tempRepo({
      "docs/adr/0001-a.md": adr("Accepted", "Do A"),
      "docs/adr/0002-b.md": adr("Maybe", "Do B"),
      "docs/adr/README.md":
        "| ADR | Title | Status |\n|---|---|---|\n| 0001 | [Do A](0001-a.md) | Proposed |\n",
    });
    try {
      const m = messages(checkAdrIndex({ root: t.root }));
      assert.match(m, /0001-a\.md is listed without its status "Accepted"/);
      assert.match(m, /does not list 0002-b\.md/);
      assert.match(m, /status "Maybe"/);
    } finally {
      t.cleanup();
    }
  });

  it("--write regenerates in place, keeping the preamble and hand-written Decision cells", () => {
    const t = tempRepo({
      "docs/adr/0001-a.md": adr("Accepted", "Do A"),
      "docs/adr/0002-b.md": `---\nstatus: Proposed\ndecision: B in one line\n---\n\n# ADR-0002: Do B\n`,
      "docs/adr/README.md":
        "# ADRs\n\nPreamble.\n\n| ADR | Title | Status | Decision |\n|---|---|---|---|\n| 0001 | [Old](0001-a.md) | Proposed | Keep me |\n\nFooter.\n",
    });
    try {
      const r = checkAdrIndex({ root: t.root, write: true });
      assert.deepEqual(r.findings, [], messages(r));
      const out = renderIndex(undefined, listAdrs(t.root));
      assert.match(out, /adr-index:start/);
      const again = checkAdrIndex({ root: t.root });
      assert.equal(again.ok, true, messages(again));
    } finally {
      t.cleanup();
    }
  });

  it("parses front matter with a leading blank line and an inline comment", () => {
    const a = parseAdr(
      "0000-template.md",
      "---\n\nid: ADR-NNNN\nstatus: Proposed # Proposed | Accepted\n---\n\n# ADR-NNNN: <title>\n",
    );
    assert.equal(a.status, "Proposed");
  });
});

describe("codeowners", () => {
  const sensitive = "crates/hn-jail/**  # C-07\n**/Dockerfile  # C-25\n";

  it("renders from sensitive-paths.txt and keeps the existing owner", () => {
    const text = renderCodeowners(parseSensitive(sensitive), "@someone");
    assert.match(text, /^\/crates\/hn-jail\/\*\* @someone$/m);
    assert.match(text, /^\*\*\/Dockerfile @someone$/m);
    assert.equal(existingOwner(text), "@someone");
  });

  it("fires on drift and passes after --write", () => {
    const t = tempRepo({
      ".github/sensitive-paths.txt": sensitive,
      ".github/CODEOWNERS": "* @OWNER\n/crates/hn-jail/ @OWNER\n",
    });
    try {
      assert.equal(runCodeowners({ root: t.root }).ok, false);
      assert.equal(runCodeowners({ root: t.root, write: true }).ok, true);
      const after = runCodeowners({ root: t.root });
      assert.equal(after.ok, true, messages(after));
      assert.match(after.notes.join(), /owner @OWNER/);
    } finally {
      t.cleanup();
    }
  });
});
