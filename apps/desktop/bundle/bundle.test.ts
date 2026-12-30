import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  cargoParts,
  nativeParts,
  npmParts,
  pageInputs,
  partsOfLibraries,
  writeLicences,
} from "./licences";
import { differences, listFiles, MANIFEST, type Manifest } from "./manifest";

const REPO = join(import.meta.dir, "../../..");
let root = "";
beforeEach(() => {
  root = fs.mkdtempSync(join(tmpdir(), "hn-bundle-"));
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

function write(path: string, text = path) {
  const file = join(root, path);
  fs.mkdirSync(join(file, ".."), { recursive: true });
  fs.writeFileSync(file, text);
  return file;
}

describe("the manifest", () => {
  const manifestOf = (): Manifest => ({
    format: 1,
    version: "1.2.3",
    target: "linux-x64",
    solver: "skeleton",
    build: "unsigned test build",
    files: listFiles(root),
  });

  test("lists every file but itself, sorted, with its hash", () => {
    for (const path of ["lib/b/.hidden", "hostd", "agentd", MANIFEST]) write(path);
    expect(listFiles(root).map(({ path }) => path)).toEqual(["agentd", "hostd", "lib/b/.hidden"]);
    expect(listFiles(root)[0]).toEqual({
      path: "agentd",
      sha256: new Bun.CryptoHasher("sha256").update("agentd").digest("hex"),
      bytes: 6,
    });
  });

  test("a whole folder has no differences", () => {
    write("hostd");
    write("lib/a");
    const manifest = manifestOf();
    write(MANIFEST, JSON.stringify(manifest));
    expect(differences(root, manifest)).toEqual([]);
  });

  test("names what is missing, changed and not listed", () => {
    for (const path of ["agentd", "hn-jail", "hostd"]) write(path);
    const manifest = manifestOf();
    fs.rmSync(join(root, "agentd"));
    write("hn-jail", "another");
    write("lib/extra");
    expect(differences(root, manifest)).toEqual([
      "missing: agentd",
      "changed: hn-jail",
      "not listed: lib/extra",
    ]);
  });

  // Windows lets only an administrator make a link, and no bundle for it has one.
  test.skipIf(process.platform === "win32")("a link that points elsewhere is a change", () => {
    write("hostd");
    fs.symlinkSync("hostd", join(root, "hn"));
    const manifest = manifestOf();
    expect(manifest.files).toContainEqual({ path: "hn", link: "hostd" });
    fs.rmSync(join(root, "hn"));
    fs.symlinkSync("/bin/sh", join(root, "hn"));
    expect(differences(root, manifest)).toEqual(["changed: hn"]);
  });
});

describe("the licence texts", () => {
  const pkg = (name: string, more: object) => {
    const folder = `node_modules/.pnpm/${name.replace("/", "+")}@1.0.0/node_modules/${name}`;
    write(`${folder}/package.json`, JSON.stringify({ name, version: "1.0.0", ...more }));
    return folder;
  };

  test("each npm package of a build comes once, with its text", () => {
    const folder = pkg("@example/one", { license: "MIT" });
    write(`${folder}/LICENSE`);
    const inputs = { [`${folder}/a.js`]: {}, [`${folder}/deep/b.js`]: {}, "src/main.ts": {} };
    const parts = npmParts({ inputs }, root);
    expect(parts.map(({ name, licence }) => [name, licence])).toEqual([["@example/one", "MIT"]]);
    expect(parts[0]?.texts).toEqual([join(root, folder, "LICENSE")]);
  });

  test("a package without a text or without a licence stops the build", () => {
    const one = pkg("one", { license: "MIT" });
    expect(() => npmParts({ inputs: { [`${one}/a.js`]: {} } }, root)).toThrow("no licence text");
    const two = pkg("two", {});
    write(`${two}/LICENSE`);
    expect(() => npmParts({ inputs: { [`${two}/a.js`]: {} } }, root)).toThrow("no licence");
  });

  test("a package without a text of its own gets the one of its project", () => {
    const folder = pkg("@react-native/js-polyfills", { license: "MIT" });
    const [part] = npmParts({ inputs: { [`${folder}/a.js`]: {} } }, root);
    expect(fs.readFileSync(part?.texts[0] ?? "", "utf8")).toContain("Meta Platforms");
    const other = pkg("@react-native/normalize-colors", { license: "Apache-2.0" });
    expect(() => npmParts({ inputs: { [`${other}/a.js`]: {} } }, root)).toThrow("no licence text");
  });

  test("the packages of the page come from its source map", () => {
    const sources = ["__prelude__", "\0shim:a/b.js", "/node_modules/react-dom/a.js", "/apps/b.ts"];
    const map = { sections: [{ map: { sources: sources.slice(0, 2) } }, { map: { sources } }] };
    expect(Object.keys(pageInputs(map).inputs)).toEqual([
      "node_modules/react-dom/a.js",
      "apps/b.ts",
    ]);
    expect(() => pageInputs({ sources: ["/apps/b.ts"] })).toThrow("names no react-dom");
    const strange = [...sources, "npm:other/a.js"];
    expect(() => pageInputs({ sources: strange })).toThrow("npm:other/a.js");
  });

  test("only crates that are linked are listed, in the version that is linked", () => {
    const crate = (name: string, version: string, source: string | null = "registry") => {
      write(`${name}-${version}/LICENSE-MIT`);
      const manifest_path = join(root, `${name}-${version}`, "Cargo.toml");
      return { name, version, license: "MIT", source, manifest_path };
    };
    const packages = [
      crate("serde", "1.0.0"),
      crate("serde", "2.0.0"),
      crate("syn", "1.0.0"),
      crate("engined", "0.0.0", null),
    ];
    const tree = "engined v0.0.0 (/repo/crates/engined)\nserde v2.0.0\nserde v2.0.0 (*)\n";
    const parts = cargoParts({ packages }, tree);
    expect(parts.map(({ name, version }) => `${name} ${version}`)).toEqual(["serde 2.0.0"]);
  });

  test("a shared library that nobody knows stops the build", () => {
    expect(() => partsOfLibraries(["libortools.so.9", "libnew.so.1"])).toThrow("libnew.so.1");
  });

  test("a bundle without CP-SAT names none of its libraries", () => {
    const names = partsOfLibraries([]).map(({ name }) => name);
    expect(names).toContain("Bun");
    expect(names.join()).not.toMatch(/OR-Tools|COIN|Abseil/);
    const all = partsOfLibraries(["libscip.so.10.0", "libCbc.so.2"]).map(({ name }) => name);
    expect(all).toEqual(expect.arrayContaining(["SCIP", "SoPlex, inside SCIP", "COIN-OR Cbc"]));
  });

  test("the listed versions are those that the repository pins", () => {
    for (const { name, pin } of nativeParts()) {
      if (!pin) continue;
      const text = fs.readFileSync(join(REPO, pin.file), "utf8");
      expect(`${name}: ${text.includes(pin.text)}`).toBe(`${name}: true`);
    }
  });

  test("the index names each part with its text", () => {
    const text = write("from/LICENSE", "the text");
    const part = { name: "@example/one", version: "1.0.0", licence: "MIT", source: "s" };
    writeLicences(join(root, "out"), [
      { ...part, texts: [text] },
      { ...part, texts: [text] },
    ]);
    expect(fs.readdirSync(join(root, "out")).sort()).toEqual([
      "@example_one_1.0.0.txt",
      "index.txt",
    ]);
    const index = fs.readFileSync(join(root, "out", "index.txt"), "utf8");
    expect(index).toContain("Text: @example_one_1.0.0.txt");
  });
});
