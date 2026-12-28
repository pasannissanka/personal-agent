import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { childrenUp } from "./beside";
import { removeDirectory } from "./places";
import { IS_WINDOWS } from "./windows";

/**
 * A second child that works together with one that has ended: it keeps putting a link to other files in place of the
 * directories below the first argument, and back, until nothing is left of them.
 */
const SWAPPER = `
import { existsSync, readdirSync, renameSync, symlinkSync, unlinkSync } from "node:fs";
import { join } from "node:path";

const [root, victim] = process.argv.slice(-2);
const attempt = (run) => {
  try {
    run();
    return true;
  } catch {
    return false;
  }
};
const names = readdirSync(root);
process.stdout.write("ready");
while (existsSync(root)) {
  for (const name of names) {
    const [path, aside] = [join(root, name), join(root, name + ".aside")];
    if (!attempt(() => renameSync(path, aside))) continue;
    if (attempt(() => symlinkSync(victim, path, "junction"))) {
      // For up to a millisecond, so that a clean-up meets the link at every one of its steps.
      for (const end = performance.now() + Math.random(); performance.now() < end; );
      attempt(() => unlinkSync(path));
    }
    attempt(() => renameSync(aside, path));
  }
}
`;
const FILES = Array.from({ length: 20 }, (_, i) => `file-${i}`);
let base = "";

beforeEach(() => {
  base = fs.realpathSync.native(fs.mkdtempSync(join(tmpdir(), "hn-places-")));
});
afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

function fill(dir: string) {
  fs.mkdirSync(dir, { recursive: true });
  for (const name of FILES) fs.writeFileSync(join(dir, name), "synthetic");
}

/** Removes a directory while another process swaps the ones in it. Returns how many other files are still there. */
async function race(round: number, removeIt: (path: string) => unknown): Promise<number> {
  const [root, victim] = [join(base, `root-${round}`), join(base, "victim")];
  fill(victim);
  for (let i = 0; i < 40; i++) fill(join(root, "tmp", `dir-${i}`));
  const left = () => fs.readdirSync(victim).length;
  const other = Bun.spawn([process.execPath, "-e", SWAPPER, join(root, "tmp"), victim]);
  try {
    await other.stdout.getReader().read();
    // It can put something back while a directory is being removed, so once is not enough.
    for (let i = 0; i < 200 && fs.existsSync(root) && left() === FILES.length; i++) {
      removeIt(root);
    }
  } finally {
    other.kill();
    await other.exited;
  }
  return left();
}

/** What `removeDirectory` must not do: look first, and then go by the name. Waits between the two for a link to come. */
function removeByName(path: string): void {
  try {
    for (const entry of fs.readdirSync(path, { withFileTypes: true })) {
      const below = join(path, entry.name);
      if (entry.isDirectory()) {
        for (const end = Date.now() + 50; Date.now() < end && !isLink(below); );
        removeByName(below);
      } else fs.unlinkSync(below);
    }
    fs.rmdirSync(path);
  } catch {
    // Swapped meanwhile.
  }
}

const isLink = (path: string) =>
  fs.lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink() ?? false;

describe("clean-up beside a child that still runs", () => {
  test("C-06 a link that comes in place of a directory leads to no other files", async () => {
    for (let round = 0; round < 10; round++) {
      expect(await race(round, (path) => removeDirectory(path, 1))).toBe(FILES.length);
    }
  }, 60_000);

  test.skipIf(!IS_WINDOWS)(
    "C-06 a directory that can only go by name waits until no other child is up",
    () => {
      const root = join(base, "read-only");
      fill(root);
      fs.chmodSync(join(root, "file-0"), 0o400);
      const [leave, leaveOther] = [childrenUp?.enter(), childrenUp?.enter()];
      const isRemoved = removeDirectory(root, 1);
      // Whether Windows lets a read-only file go is not up to hostd. If it does, nothing had to be opened.
      expect(fs.existsSync(root)).toBe(!isRemoved);
      if (!isRemoved) expect(fs.statSync(join(root, "file-0")).mode & 0o200).toBe(0);
      leaveOther?.();
      expect(removeDirectory(root, 1)).toBe(true);
      leave?.();
    },
  );

  test("the same swaps lead a clean-up that goes by name to other files", async () => {
    let left = FILES.length;
    for (let round = 0; round < 50 && left === FILES.length; round++) {
      left = await race(round, removeByName);
    }
    expect(left).toBeLessThan(FILES.length);
  }, 60_000);
});
