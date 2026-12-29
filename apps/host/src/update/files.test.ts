import { createHash } from "node:crypto";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { checkFiles } from "./files";

let dir = "";
beforeEach(() => {
  dir = fs.mkdtempSync(join(tmpdir(), "hn-files-"));
  fs.mkdirSync(join(dir, "lib"));
  const files = ["hostd", "lib/solver.so"].map((path) => {
    fs.writeFileSync(join(dir, path), path);
    return { path, sha256: createHash("sha256").update(path).digest("hex") };
  });
  const all = [...files, { path: "hn", link: "hostd" }];
  fs.writeFileSync(join(dir, "manifest.json"), JSON.stringify({ files: all }));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

test("C-25 a version with a damaged or missing file does not pass", async () => {
  await checkFiles(dir);
  fs.writeFileSync(join(dir, "lib/solver.so"), "other");
  await expect(checkFiles(dir)).rejects.toThrow("damaged: lib/solver.so");
  fs.rmSync(join(dir, "lib/solver.so"));
  await expect(checkFiles(dir)).rejects.toThrow("ENOENT");
});

test("a folder without a list is not checked", async () => {
  fs.rmSync(join(dir, "manifest.json"));
  await checkFiles(dir);
});
