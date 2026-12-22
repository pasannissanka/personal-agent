// changedFiles feeds every diff check (C-18, C-24, C-25, C-27), so it must never under-report.
import assert from "node:assert/strict";
import { mkdirSync, renameSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { changedFiles, git } from "./fsutil.ts";
import { tempRepo } from "./testutil.ts";

describe("C-18 C-24 C-25 C-27 changedFiles", () => {
  it("lists a moved file at both paths and throws when git fails", () => {
    const from = "crates/hn-jail/src/a.rs";
    const t = tempRepo({ [from]: "fn main() {}\n".repeat(20) });
    const run = (...args: string[]): void => assert.ok(git(t.root, args).ok, args.join(" "));
    try {
      run("init", "-q", "-b", "main");
      run("config", "user.name", "Test Persona");
      run("config", "user.email", "persona@example.com");
      run("config", "core.hooksPath", "no-hooks");
      assert.deepEqual(changedFiles(t.root), [from], "works before the first commit");
      run("add", "-A");
      run("commit", "-q", "--no-gpg-sign", "-m", "base");

      mkdirSync(join(t.root, "docs"));
      renameSync(join(t.root, from), join(t.root, "docs/a.rs"));
      run("add", "-A");
      const both = [from, "docs/a.rs"];
      assert.deepEqual(changedFiles(t.root), both);
      assert.deepEqual(changedFiles(t.root, { staged: true }), both);
      run("commit", "-q", "--no-gpg-sign", "-m", "move");
      assert.deepEqual(changedFiles(t.root, { base: "HEAD~1" }), both);

      assert.throws(() => changedFiles(t.root, { base: "no-such-ref" }), /failed/);
    } finally {
      t.cleanup();
    }
  });
});
