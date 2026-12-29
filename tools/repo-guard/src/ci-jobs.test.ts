// WS10-P1-01: the scripts in ci.yml that decide whether the jail job runs and whether ci-ok passes. The tests run
// the scripts themselves, as they stand in the workflow.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { REPO_ROOT } from "./testutil.ts";

const ci = readFileSync(join(REPO_ROOT, ".github/workflows/ci.yml"), "utf8").replace(/\r\n/g, "\n");

/** Text of one job: from its two-space key to the next one. */
const jobText = (name: string): string =>
  ci.split(/^ {2}(?=[\w-]+:\s*$)/m).find((b) => b.startsWith(`${name}:`)) ?? "";

/** The last `run: |` script of a job. */
function script(name: string): string {
  const body =
    jobText(name)
      .split(/^ {8}run: \|\n/m)
      .at(-1) ?? "";
  return body
    .split("\n")
    .filter((line) => line.startsWith("          ") || line === "")
    .map((line) => line.slice(10))
    .join("\n");
}

/** Runs a script as Actions does, and gives its exit code and outputs. */
function sh(name: string, env: Record<string, string>, cwd = REPO_ROOT) {
  const dir = mkdtempSync(join(tmpdir(), "hn-ci-"));
  const file = join(dir, "output");
  writeFileSync(file, "");
  try {
    const { status, stdout, stderr } = spawnSync("bash", ["-e", "-c", script(name)], {
      cwd,
      env: { PATH: process.env.PATH ?? "", GITHUB_OUTPUT: file, ...env },
      encoding: "utf8",
    });
    const lines = readFileSync(file, "utf8").trim().split("\n");
    const outputs = Object.fromEntries(
      lines.map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]),
    );
    return { status, outputs, text: stdout + stderr };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("changes", () => {
  const FILES = [
    "crates/hn-jail/src/linux.rs",
    "apps/host/src/launcher/index.ts",
    "apps/host/src/egress/index.ts",
    "docs/notes.md",
    "apps/desktop/src-tauri/src/main.rs",
    "apps/host/src/transport/server.ts",
    "apps/host/src/cli/node.ts",
    "crates/hn-specs/src/lib.rs",
    "packages/spec-schema/src/index.ts",
    "specs/fixtures/local-response/v1/valid/host.json",
    "apps/desktop/service/linux/homenode.service",
  ];
  const INSTALLER = [
    "apps/desktop/installer/build.sh",
    "apps/desktop/src-tauri/tauri.conf.json",
    "pnpm-lock.yaml",
  ];
  const AS = ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false"];

  /** The outputs for a change to a small repo that holds FILES. */
  function changed(
    change: (git: (...args: string[]) => string, dir: string) => void,
    event = "pull_request",
  ) {
    const dir = mkdtempSync(join(tmpdir(), "hn-ci-repo-"));
    const git = (...args: string[]) =>
      execFileSync("git", [...AS, ...args], { cwd: dir, encoding: "utf8" }).trim();
    try {
      git("init", "-q");
      for (const file of [...FILES, ...INSTALLER]) {
        mkdirSync(join(dir, dirname(file)), { recursive: true });
        writeFileSync(join(dir, file), `synthetic ${file}\n`.repeat(20));
      }
      git("add", ".");
      git("commit", "-qm", "base");
      const base = git("rev-parse", "HEAD");
      change(git, dir);
      git("commit", "-qam", "change");
      const env =
        event === "push"
          ? { PR_BASE: "", MG_BASE: "", PUSH_BEFORE: base, EVENT: event }
          : { PR_BASE: base, MG_BASE: "", PUSH_BEFORE: "", EVENT: event };
      const { status, outputs, text } = sh("changes", env, dir);
      assert.equal(status, 0, text);
      return outputs;
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  for (const file of FILES.slice(0, 3)) {
    it(`C-07 a change to ${file} calls for the jail job`, () => {
      const out = changed((_, dir) => writeFileSync(join(dir, file), "changed\n"));
      assert.equal(out.jail, "true");
    });
    it(`C-07 moving ${file} away calls for it too`, () => {
      const out = changed((git) => git("mv", file, "docs/moved.txt"));
      assert.equal(out.jail, "true");
    });
  }

  for (const name of ["é.rs", 'a "b".rs', "a\\b.rs"]) {
    // The script runs only on Linux (`runs-on` of the job), so nothing goes unchecked.
    const skip =
      process.platform === "win32" && /["\\]/.test(name) && "Windows refuses this file name";
    it(`C-07 a new file with the unusual name ${name} calls for it too`, { skip }, () => {
      const out = changed((git, dir) => {
        writeFileSync(join(dir, "crates/hn-jail/src", name), "new\n");
        git("add", ".");
      });
      assert.deepEqual([out.rust, out.jail], ["true", "true"]);
    });
  }

  it("a change to the docs does not", () => {
    const out = changed((_, dir) => writeFileSync(join(dir, "docs/notes.md"), "changed\n"));
    assert.deepEqual(
      [out.ts, out.rust, out.jail, out.desktop, out.installer],
      ["false", "false", "false", "false", "false"],
    );
  });

  // The app, and what its client of hostd and its tray rely on (WS10-P2-06, -07).
  for (const file of FILES.slice(4)) {
    it(`a change to ${file} calls for the desktop job`, () => {
      const out = changed((_, dir) => writeFileSync(join(dir, file), "changed\n"));
      assert.equal(out.desktop, "true");
    });
  }

  for (const file of INSTALLER) {
    it(`a change to ${file} calls for the installers`, () => {
      const out = changed((_, dir) => writeFileSync(join(dir, file), "changed\n"));
      assert.equal(out.installer, "true");
    });
  }

  it("a change that the desktop app does not rely on does not call for its job", () => {
    const other = changed((_, dir) =>
      writeFileSync(join(dir, "crates/hn-jail/src/linux.rs"), "changed\n"),
    );
    assert.deepEqual([other.desktop, other.installer], ["false", "false"]);
  });

  // The PR ran the long jobs already.
  for (const file of ["crates/hn-jail/src/linux.rs", "apps/desktop/src-tauri/src/main.rs"]) {
    it(`on main ${file} calls for the short jobs only`, () => {
      const out = changed((_, dir) => writeFileSync(join(dir, file), "changed\n"), "push");
      const { rust, jail, desktop, installer } = out;
      assert.deepEqual([rust, jail, desktop, installer], ["true", "false", "false", "false"]);
    });
  }

  it("a run by hand calls for every job, and only on main", () => {
    const env = { PR_BASE: "", MG_BASE: "", PUSH_BEFORE: "", EVENT: "workflow_dispatch" };
    const { status, outputs } = sh("changes", { ...env, REF: "refs/heads/main" });
    const { ts, rust, jail, desktop, installer } = outputs;
    assert.equal(status, 0);
    assert.deepEqual([ts, rust, jail, desktop, installer], Array(5).fill("true"));
    // Else a PR's commit would get a ci-ok without the check of its Security review block.
    assert.notEqual(sh("changes", { ...env, REF: "refs/heads/feature" }).status, 0);
  });

  it("on main new Rust dependencies call for the long jobs, which renew the caches", () => {
    const out = changed((git, dir) => {
      writeFileSync(join(dir, "Cargo.lock"), "new\n");
      git("add", ".");
    }, "push");
    assert.deepEqual([out.jail, out.desktop, out.installer], ["true", "true", "true"]);
  });
});

describe("jail-matrix", () => {
  const cases: [title: string, changed: string, labels: string, run: string][] = [
    ["a matching path", "true", "null", "true"],
    ["the label ci:full", "false", '["docs","ci:full"]', "true"],
    ["neither", "false", '["ci:fullish"]', "false"],
    ["an unknown answer", "", "null", "true"],
  ];
  for (const [title, JAIL_CHANGED, LABELS, expected] of cases) {
    it(`C-07 ${title}: run=${expected}`, () => {
      const { status, outputs, text } = sh("jail-matrix", { JAIL_CHANGED, LABELS });
      assert.equal(status, 0, text);
      assert.equal(outputs.run, expected);
    });
  }

  it("the jail job runs on Linux, macOS and Windows", () => {
    const jail = jobText("jail");
    assert.match(jail, /^ {4}if: needs\.jail-matrix\.outputs\.run == 'true' && /m);
    assert.match(jail, /^ {8}os: \[macos-15, ubuntu-24\.04, ubuntu-24\.04-arm, windows-2025\]$/m);
    assert.match(jail, /^ {4}runs-on: \$\{\{ matrix\.os \}\}$/m);
    assert.doesNotMatch(jail, /continue-on-error/);
  });
});

describe("a draft PR", () => {
  // ci-ok is not told about drafts: a job skipped for that reason still had something to check, so ci-ok fails.
  for (const name of ["ts", "rust", "jail", "desktop", "installers", "installed"]) {
    it(`does not run ${name}`, () => {
      assert.match(jobText(name), /^ {4}if: .+ == 'true' && !github\.event\.pull_request\.draft$/m);
    });
  }

  it("runs them once it is ready for review", () => {
    assert.match(ci, /^ {4}types: \[.*\bready_for_review\b.*\]$/m);
  });

  it("cannot pass ci-ok by being a draft", () => {
    assert.doesNotMatch(script("ci-ok"), /draft/);
  });
});

describe("ci-ok", () => {
  const job = (result: string, outputs: Record<string, string> = {}) => ({ result, outputs });
  const NEEDS = {
    changes: job("success", {
      ts: "true",
      rust: "true",
      jail: "true",
      desktop: "true",
      installer: "true",
    }),
    ts: job("success"),
    rust: job("success"),
    guard: job("success"),
    "jail-matrix": job("success", { run: "true" }),
    jail: job("success"),
    desktop: job("success"),
    installers: job("success"),
    installed: job("success"),
    secrets: job("success"),
  };
  /** Nothing to check for ts, rust, jail, desktop and the installers. */
  const IDLE = {
    changes: job("success", {
      ts: "false",
      rust: "false",
      jail: "false",
      desktop: "false",
      installer: "false",
    }),
    ts: job("skipped"),
    rust: job("skipped"),
    "jail-matrix": job("success", { run: "false" }),
    jail: job("skipped"),
    desktop: job("skipped"),
    installers: job("skipped"),
    installed: job("skipped"),
  };
  const isOk = (over: object = {}) =>
    sh("ci-ok", { NEEDS: JSON.stringify({ ...NEEDS, ...over }) }).status === 0;

  it("passes when every job passed, and when a skipped job had nothing to check", () => {
    assert.equal(isOk(), true);
    assert.equal(isOk(IDLE), true);
  });

  for (const name of Object.keys(NEEDS)) {
    for (const result of ["failure", "cancelled", "skipped"]) {
      it(`fails when ${name} should have run and ends as ${result}`, () => {
        assert.equal(isOk({ [name]: job(result) }), false);
      });
    }
  }

  it("C-07 fails when jail is skipped and a matching path changed, whatever jail-matrix says", () => {
    const over = { "jail-matrix": job("success", { run: "false" }), jail: job("skipped") };
    assert.equal(isOk(over), false);
  });

  it("C-07 fails when jail is skipped although ci:full asked for it", () => {
    assert.equal(isOk({ ...IDLE, "jail-matrix": job("success", { run: "true" }) }), false);
  });

  it("fails when nobody said what changed", () => {
    assert.equal(isOk({ ...IDLE, changes: job("success") }), false);
  });

  it("needs every other job of the workflow", () => {
    const all = [...ci.slice(ci.indexOf("\njobs:")).matchAll(/^ {2}([\w-]+):\s*$/gm)];
    const list = /^ {2}ci-ok:[\s\S]*?^ {4}needs: \[(.*)\]/m.exec(ci)?.[1]?.split(/,\s*/) ?? [];
    assert.deepEqual([...list, "ci-ok"].sort(), all.map((m) => m[1]).sort());
  });
});
