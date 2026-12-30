// What the packages are made of. The packages themselves are tested in linux.test.ts and windows.test.ts.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runProgram } from "@hn/testkit";
import { listFiles, MANIFEST } from "../bundle/manifest";
import { script, stage } from "./stage";

let root = "";
beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), "hn-stage-")));
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

/** Stages a small bundle and gives the settings for Tauri. */
function staged(version = "1.2.3", target = "linux-x64", harm = (_bundle: string) => {}) {
  const [bundle, built, out, programs] = ["bundle", "built", "out", "programs"].map((name) =>
    join(root, name),
  ) as [string, string, string, string];
  for (const dir of [bundle, built, programs]) fs.mkdirSync(dir);
  fs.writeFileSync(join(bundle, "hostd"), "hostd", { mode: 0o755 });
  const files = listFiles(bundle);
  fs.writeFileSync(join(bundle, MANIFEST), JSON.stringify({ format: 1, version, target, files }));
  fs.writeFileSync(join(built, "cargo.json"), JSON.stringify({ packages: [] }));
  fs.writeFileSync(join(built, "tree.txt"), "");
  const map = { sources: ["/apps/client/node_modules/react-dom/index.js"] };
  fs.writeFileSync(join(built, "web.js.map"), JSON.stringify({ sections: [{ map }] }));
  for (const name of ["hn-starter.exe", "hn.exe"]) fs.writeFileSync(join(programs, name), name);
  harm(bundle);
  stage(bundle, built, out, programs);
  return { out, config: JSON.parse(fs.readFileSync(join(out, "tauri.json"), "utf8")) };
}

describe("the stage", () => {
  test("the .deb holds the bundle with the hash of every file, and says what it is", () => {
    const { out, config } = staged();
    expect(config.version).toBe("1.2.3");
    // So the settings of the updater stay those that src-tauri/tests/config.rs checks (C-22).
    expect(Object.keys(config).sort()).toEqual(["bundle", "version"]);
    expect(config.bundle.longDescription).toContain("unsigned test build");
    const { files } = config.bundle.linux.deb;
    const licences = fs.readdirSync(files["/usr/share/doc/home-node/licences"]);
    expect(licences.some((name) => name.startsWith("react-dom_"))).toBe(true);
    expect(files["/usr/lib/homenode/package/1.2.3"]).toBe(join(out, "node", "1.2.3"));
    const sums = fs.readFileSync(files["/usr/lib/homenode/package/1.2.3.sha256"], "utf8");
    const names = sums.trim().split("\n");
    expect(names.map((line) => line.split("  ")[1])).toEqual(["hostd", MANIFEST]);
  });

  test("the setup.exe is for the current user and brings install.ps1 and the starter", () => {
    const { out, config } = staged("1.2.3", "win32-x64");
    expect(config.bundle.windows.nsis.installMode).toBe("currentUser");
    expect(config.bundle.windows.allowDowngrades).toBe(false);
    const names = ["1.2.3", "hn-starter.exe", "hn.exe", "install.ps1"];
    expect(fs.readdirSync(join(out, "node")).sort()).toEqual(names);
  });

  test("refuses a damaged bundle", () => {
    const harm = (bundle: string) => fs.writeFileSync(join(bundle, "hostd"), "another");
    expect(() => staged("1.2.3", "linux-x64", harm)).toThrow("changed: hostd");
  });

  test.each(["1.2", "1.2.3'; id #", "../1.2.3", "1.2.3-rc.tmp"])(
    "refuses the version %s",
    (version) => {
      expect(() => staged(version)).toThrow("not a version");
    },
  );

  // The window of the app says it too: apps/client tests that.
  test("the first window of the setup.exe says that it is an unsigned test build", () => {
    const hooks = fs.readFileSync(join(import.meta.dir, "windows/hooks.nsh"), "utf8");
    const welcome = /^!define MUI_WELCOMEPAGE_TEXT "(.*)"$/m.exec(hooks);
    expect(welcome?.[1]).toContain("unsigned test build");
  });
});

describe.skipIf(process.platform !== "linux")("the scripts of the .deb", () => {
  const names = ["preinst", "postinst", "prerm", "postrm"];

  test.each(names)("%s is whole and sh can read it", async (name) => {
    const text = script(`installer/linux/${name}.sh`, "1.2.3");
    expect(text).toStartWith("#!/bin/sh\n");
    expect(text).not.toMatch(/@INCLUDE|@VERSION/);
    const file = join(root, name);
    fs.writeFileSync(file, text);
    expect(await runProgram("sh", ["-n", file], {})).toEqual({ code: 0, out: "", err: "" });
  });

  test.each([
    ["1.0.0", ["0.9.0"], 0],
    ["1.0.0", ["1.0.0"], 0],
    ["1.0.0", ["1.0.0-rc.2"], 0],
    ["1.0.0-rc.10", ["1.0.0-rc.9"], 0],
    ["1.0.0", ["2.0.0.tmp", "other"], 0],
    ["1.0.0", ["0.9.0", "1.0.1-rc.1"], 1],
    ["1.0.0-rc.1", ["1.0.0"], 1],
  ])("preinst of %s beside %j ends with %i", async (version, there, code) => {
    for (const name of there) fs.mkdirSync(join(root, "versions", name), { recursive: true });
    const text = script("installer/linux/preinst.sh", version);
    const file = join(root, "preinst");
    fs.writeFileSync(file, text.replace("root=/usr/lib/homenode", `root='${root}'`));
    expect((await runProgram("sh", [file, "install"], {})).code).toBe(code);
  });
});
