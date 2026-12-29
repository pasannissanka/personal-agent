import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { failedVersion, installedVersion, StartMarks } from "./marks";

let dir = "";
beforeEach(() => {
  dir = fs.mkdtempSync(join(tmpdir(), "hn-marks-"));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const file = () => join(dir, "version-marks");
const write = (...lines: string[]) => fs.writeFileSync(file(), lines.map((l) => `${l}\n`).join(""));
const read = () => (fs.existsSync(file()) ? fs.readFileSync(file(), "utf8").split("\n") : [""]);
const marks = new StartMarks("1.3.0");

describe("what hostd says about its version", () => {
  test("it is good once it serves, and other lines stay as they are", () => {
    write("1.2.0 good", "1.3.0 starts 2 store.closed", "9.0.0 a word of a later version");
    expect(marks.serves(dir)).toBe(true);
    const lines = ["1.2.0 good", "9.0.0 a word of a later version", "1.3.0 good", ""];
    expect(read()).toEqual(lines);
    const { mtimeNs } = fs.statSync(file(), { bigint: true });
    expect(marks.serves(dir)).toBe(true);
    expect(fs.statSync(file(), { bigint: true }).mtimeNs).toBe(mtimeNs);
  });

  test("an update of the database that was taken back fails it at once", () => {
    write("1.2.0 good", "1.3.0 starts 1");
    marks.ends(dir, "store.rolled_back", false);
    expect(read()).toEqual(["1.2.0 good", "1.3.0 failed store.rolled_back", ""]);
  });

  test("any other failure is counted, with its code", () => {
    write("1.3.0 starts 2");
    marks.ends(dir, "store.library_unusable", false);
    expect(read()).toEqual(["1.3.0 starts 2 store.library_unusable", ""]);
    marks.ends(dir, "EACCES: canary text", false);
    expect(read()).toEqual(["1.3.0 starts 2 host.internal", ""]);
  });

  test.each([
    ["a stop by the user", undefined, false],
    ["a wrong setting", "cli.bad_setting", true],
    ["another hostd that runs", "cli.node_in_use", false],
    ["a keyring that is locked", "vault.key_unavailable", false],
  ])("%s is not counted", (_, code, isSetting) => {
    write("1.3.0 starts 2");
    marks.ends(dir, code, isSetting);
    expect(read()).toEqual(["1.3.0 starts 1", ""]);
    marks.ends(dir, code, isSetting);
    expect(read()).toEqual([""]);
  });

  test("a good version stays good, and one that nobody counts gets no mark", () => {
    marks.ends(dir, "store.closed", false);
    expect(fs.existsSync(file())).toBe(false);
    write("1.3.0 good");
    marks.ends(dir, "store.rolled_back", false);
    expect(read()).toEqual(["1.3.0 good", ""]);
  });

  test("a version that failed gets one more start when only it can open the database", () => {
    write("1.2.0 good", "1.3.0 failed store.closed", "9.0.0 words");
    new StartMarks("1.2.0").ends(dir, "store.schema_newer", false);
    expect(read()).toEqual(["1.2.0 good", "9.0.0 words", "1.3.0 starts 2 store.closed", ""]);
    write("1.1.0 failed store.closed", "1.3.0 starts 2");
    marks.ends(dir, "store.schema_newer", false);
    expect(read()).toEqual(["1.1.0 failed store.closed", "1.3.0 starts 2 store.schema_newer", ""]);
    write("1.2.0 good", "1.3.0 failed starter.check_failed");
    new StartMarks("1.2.0").ends(dir, "store.schema_newer", false);
    expect(read()).toEqual(["1.2.0 good", "1.3.0 failed starter.check_failed", ""]);
  });

  test("a power cut at any step leaves the old marks or the new ones", () => {
    const seen: string[] = [];
    write("1.2.0 good", "1.3.0 starts 1");
    fs.writeFileSync(join(dir, "version-marks.tmp"), "1.2.0 go"); // of an earlier cut
    const watched = new StartMarks("1.3.0", (step) => seen.push(`${step}: ${read().join("|")}`));
    expect(watched.serves(dir)).toBe(true);
    expect(seen).toEqual([
      "written: 1.2.0 good|1.3.0 starts 1|",
      "renamed: 1.2.0 good|1.3.0 good|",
    ]);
    expect(fs.readdirSync(dir)).toEqual(["version-marks"]);
  });

  test("says when it could not be stored, and throws nothing", () => {
    expect(marks.serves(join(dir, "nowhere"))).toBe(false);
    fs.mkdirSync(file());
    expect(marks.serves(dir)).toBe(false);
    expect(failedVersion(dir)).toBeUndefined();
  });
});

describe("the version that failed", () => {
  const failed = (...lines: string[]) => {
    write(...lines);
    const mark = failedVersion(dir);
    return mark && [mark.version, mark.code];
  };

  test("is shown until a newer one is good", () => {
    expect(failedVersion(dir)).toBeUndefined();
    expect(failed("1.3.0 failed store.closed", "1.2.0 good")).toEqual(["1.3.0", "store.closed"]);
    expect(failed("1.3.0 failed", "1.4.0 starts 1")).toEqual(["1.3.0", undefined]);
    expect(failed("1.3.0 failed store.closed", "1.10.0 good")).toBeUndefined();
    expect(failed("1.0.0-rc.10 failed a.b", "1.0.0-rc.9 good")).toEqual(["1.0.0-rc.10", "a.b"]);
    expect(failed("1.0.0-rc.1 failed a.b", "1.0.0 good")).toBeUndefined();
  });

  test("C-26 is shown with a code and nothing else", () => {
    expect(failed("1.3.0 failed \u001b[31mCanary text")).toEqual(["1.3.0", undefined]);
    expect(failed("canary failed store.closed")).toBeUndefined();
  });
});

test("only a hostd in a folder of the installer has a version to mark", () => {
  expect(installedVersion(join("/usr/lib/homenode/versions/1.0.0-rc.1", "hostd"))).toBe(
    "1.0.0-rc.1",
  );
  for (const folder of [
    "/usr/lib/homenode/1.0.0",
    "/x/versions/1.0.0.tmp",
    "/repo/apps/host/dist",
  ]) {
    expect(installedVersion(join(folder, "hostd"))).toBeUndefined();
  }
});
