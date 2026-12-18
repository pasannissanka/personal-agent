import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { specs } from "@hn/spec-schema";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { diffDist, renderSpecs, writeDist } from "./index.ts";

const SCHEMA_2020_12 = "https://json-schema.org/draft/2020-12/schema";

// Synthetic registry: ids and values carry no user data.
function sampleRegistry(): Record<string, z.ZodType> {
  return {
    "zeta-sample": z.object({ label: z.string(), count: z.number().int() }),
    "alpha-sample": z.enum(["one", "two", "three"]),
    "mid-sample-2": z.boolean(),
  };
}

const tempDirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "hn-codegen-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function writeRaw(dir: string, rendered: Map<string, string>): void {
  for (const [name, text] of rendered) writeFileSync(join(dir, name), text);
}

/** Leaves dir with one hand-edited, one deleted and one stale schema file, plus a non-schema file. */
function corrupt(dir: string): void {
  writeFileSync(join(dir, "alpha-sample.schema.json"), '{ "hand": "edited" }\n');
  unlinkSync(join(dir, "zeta-sample.schema.json"));
  writeFileSync(join(dir, "old.schema.json"), "{}\n");
  writeFileSync(join(dir, ".gitkeep"), "");
}

describe("renderSpecs", () => {
  it("names each file <id>.schema.json in sorted order", () => {
    const rendered = renderSpecs(sampleRegistry());
    expect([...rendered.keys()]).toEqual([
      "alpha-sample.schema.json",
      "mid-sample-2.schema.json",
      "zeta-sample.schema.json",
    ]);
  });

  it("emits JSON Schema 2020-12 with $schema, $id and the enum values", () => {
    const text = renderSpecs(sampleRegistry()).get("alpha-sample.schema.json");
    expect(text).toBeDefined();
    const schema = JSON.parse(text as string);
    expect(schema.$schema).toBe(SCHEMA_2020_12);
    expect(schema.$id).toBe("urn:hn:spec:alpha-sample");
    expect(schema.type).toBe("string");
    expect(schema.enum).toEqual(["one", "two", "three"]);
  });

  it("emits object properties and required fields", () => {
    const schema = JSON.parse(renderSpecs(sampleRegistry()).get("zeta-sample.schema.json") ?? "");
    expect(schema.$schema).toBe(SCHEMA_2020_12);
    expect(schema.$id).toBe("urn:hn:spec:zeta-sample");
    expect(schema.type).toBe("object");
    expect(Object.keys(schema.properties).sort()).toEqual(["count", "label"]);
    expect([...schema.required].sort()).toEqual(["count", "label"]);
  });

  it("formats text as 2-space JSON with a trailing newline", () => {
    for (const text of renderSpecs(sampleRegistry()).values()) {
      expect(text.endsWith("}\n")).toBe(true);
      expect(text).toBe(`${JSON.stringify(JSON.parse(text), null, 2)}\n`);
    }
  });

  it("is deterministic: two runs give byte-identical output", () => {
    const first = renderSpecs(sampleRegistry());
    const second = renderSpecs(sampleRegistry());
    expect([...second.entries()]).toEqual([...first.entries()]);
  });

  it("does not depend on registry insertion order", () => {
    const reg = sampleRegistry();
    const reversed = Object.fromEntries(Object.entries(reg).reverse());
    expect([...renderSpecs(reversed).entries()]).toEqual([...renderSpecs(reg).entries()]);
  });

  it.each(["Bad-Id", "bad_id", "1-leading-digit", "-leading-dash", "", "a/b", "../escape", "a.b"])(
    "throws on invalid spec id %j",
    (id) => {
      // Guard so a missing export (TypeError on call) cannot satisfy toThrow vacuously.
      expect(renderSpecs).toBeTypeOf("function");
      expect(() => renderSpecs({ "valid-id": z.string() })).not.toThrow();
      expect(() => renderSpecs({ "valid-id": z.string(), [id]: z.string() })).toThrow();
    },
  );

  it("renders the real @hn/spec-schema registry including data-class.schema.json", () => {
    const rendered = renderSpecs(specs);
    const text = rendered.get("data-class.schema.json");
    expect(text).toBeDefined();
    const schema = JSON.parse(text as string);
    expect(schema.$schema).toBe(SCHEMA_2020_12);
    expect(schema.$id).toBe("urn:hn:spec:data-class");
    expect([...schema.enum].sort()).toEqual(["local_only", "pseudonymizable", "shareable"]);
  });
});

describe("diffDist", () => {
  it("reports nothing for a dir that matches the rendered output", () => {
    const dir = tempDir();
    const rendered = renderSpecs(sampleRegistry());
    writeRaw(dir, rendered);
    writeFileSync(join(dir, ".gitkeep"), "");
    expect(diffDist(dir, rendered)).toEqual({ missing: [], changed: [], stale: [] });
  });

  it("reports a hand-edited file as changed, an extra file as stale and a deleted one as missing", () => {
    const dir = tempDir();
    const rendered = renderSpecs(sampleRegistry());
    writeRaw(dir, rendered);
    corrupt(dir);
    expect(diffDist(dir, rendered)).toEqual({
      missing: ["zeta-sample.schema.json"],
      changed: ["alpha-sample.schema.json"],
      stale: ["old.schema.json"],
    });
  });

  it("sorts every list", () => {
    const dir = tempDir();
    writeFileSync(join(dir, "zz-old.schema.json"), "{}\n");
    writeFileSync(join(dir, "aa-old.schema.json"), "{}\n");
    const rendered = renderSpecs(sampleRegistry());
    expect(diffDist(dir, rendered)).toEqual({
      missing: ["alpha-sample.schema.json", "mid-sample-2.schema.json", "zeta-sample.schema.json"],
      changed: [],
      stale: ["aa-old.schema.json", "zz-old.schema.json"],
    });
  });
});

describe("writeDist", () => {
  it("creates the dir when it does not exist and writes every file", () => {
    const dir = join(tempDir(), "nested", "dist");
    const rendered = renderSpecs(sampleRegistry());
    expect(writeDist(dir, rendered)).toEqual({
      written: ["alpha-sample.schema.json", "mid-sample-2.schema.json", "zeta-sample.schema.json"],
      removed: [],
    });
    for (const [name, text] of rendered) {
      expect(readFileSync(join(dir, name), "utf8")).toBe(text);
    }
  });

  it("fixes changed, missing and stale files and leaves non-schema files alone", () => {
    const dir = tempDir();
    const rendered = renderSpecs(sampleRegistry());
    writeRaw(dir, rendered);
    corrupt(dir);

    expect(writeDist(dir, rendered)).toEqual({
      written: ["alpha-sample.schema.json", "zeta-sample.schema.json"],
      removed: ["old.schema.json"],
    });
    expect(diffDist(dir, rendered)).toEqual({ missing: [], changed: [], stale: [] });
    expect(existsSync(join(dir, "old.schema.json"))).toBe(false);
    expect(existsSync(join(dir, ".gitkeep"))).toBe(true);
    expect(readdirSync(dir).sort()).toEqual([
      ".gitkeep",
      "alpha-sample.schema.json",
      "mid-sample-2.schema.json",
      "zeta-sample.schema.json",
    ]);
    for (const [name, text] of rendered) {
      expect(readFileSync(join(dir, name), "utf8")).toBe(text);
    }
  });

  it("writes nothing on a second run (idempotent)", () => {
    const dir = tempDir();
    const rendered = renderSpecs(sampleRegistry());
    writeDist(dir, rendered);
    expect(writeDist(dir, rendered)).toEqual({ written: [], removed: [] });
  });
});

const hasGit = spawnSync("git", ["--version"], { stdio: "ignore" }).status === 0;

function git(cwd: string, ...args: string[]) {
  return spawnSync(
    "git",
    [
      "-c",
      "user.name=Codegen Fixture",
      "-c",
      "user.email=fixture@example.com",
      "-c",
      "commit.gpgsign=false",
      "-c",
      "core.autocrlf=false",
      "-c",
      "init.defaultBranch=main",
      ...args,
    ],
    { cwd, encoding: "utf8" },
  );
}

function gitOk(cwd: string, ...args: string[]): string {
  const r = git(cwd, ...args);
  if (r.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${r.stderr}`);
  return r.stdout;
}

describe("specs:check mechanism (gen then git diff --exit-code)", () => {
  // Conditional skip: this fixture shells out to git; it only skips on machines without git on PATH.
  it.skipIf(!hasGit)(
    "C-18 fails when a committed specs/dist file is hand-edited or stale",
    () => {
      const repo = tempDir();
      const dist = join(repo, "specs", "dist");
      mkdirSync(dist, { recursive: true });
      const rendered = renderSpecs(sampleRegistry());

      gitOk(repo, "init", "-q");
      writeDist(dist, rendered);
      gitOk(repo, "add", "-A");
      gitOk(repo, "commit", "-q", "-m", "generated");

      // Clean tree: regenerating changes nothing, so the check passes.
      writeDist(dist, rendered);
      expect(git(repo, "diff", "--exit-code", "--", "specs/dist").status).toBe(0);

      // Someone commits a hand edit and a stale file under specs/dist.
      writeFileSync(join(dist, "alpha-sample.schema.json"), '{ "hand": "edited" }\n');
      writeFileSync(join(dist, "old.schema.json"), "{}\n");
      gitOk(repo, "add", "-A");
      gitOk(repo, "commit", "-q", "-m", "hand edit");

      // specs:check = specs:gen then git diff --exit-code.
      writeDist(dist, rendered);
      expect(git(repo, "diff", "--exit-code", "--", "specs/dist").status).toBe(1);
      const nameStatus = gitOk(repo, "diff", "--name-status", "--", "specs/dist")
        .trim()
        .split("\n")
        .sort();
      expect(nameStatus).toEqual([
        "D\tspecs/dist/old.schema.json",
        "M\tspecs/dist/alpha-sample.schema.json",
      ]);
    },
    30_000,
  );
});
