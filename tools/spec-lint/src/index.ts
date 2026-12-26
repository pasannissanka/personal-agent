/**
 * @hn/tool-spec-lint: Lints spec fixtures and packs against the contract rules.
 * Zone: dev · Workstream: WS01 · Constraints: C-04, C-18, C-24, C-28
 * Architecture: docs/architecture/12-repo-and-boundaries.md
 *
 * Reads only files: `specs/dist/*.schema.json` and `specs/fixtures/**` under a root. Runs inside
 * `pnpm specs:check`. Rules: data-class, fixture-spec, fixture-layout, fixture-json, expect-pair, synthetic-pii.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

export const PACKAGE_NAME = "@hn/tool-spec-lint" as const;

export interface Violation {
  rule: string;
  /** Path relative to the linted root, POSIX separators. */
  file: string;
  message: string;
}

/** Fixture dirs that are not one spec's versioned cases. */
const NON_SPEC_DIRS = new Set(["packs", "tool-names"]);
const DATA_CLASS_KEY = "x-hn-data-class";
const SCHEMA_SUFFIX = ".schema.json";
const EXPECT_SUFFIX = ".expect.json";
const VERSION_DIR = /^v(?:0|[1-9]\d*)$/;

/** Domains reserved for documentation and testing (RFC 2606, RFC 6761). C-28: fixtures use only these. */
const RESERVED_DOMAIN =
  /(?:^|\.)(?:example\.(?:com|org|net)|[^.]+\.(?:test|example|invalid|localhost)|localhost)$|^(?:test|example|invalid|localhost)$/i;
/** One character before the @ is enough. With a whole word, a long text without an @ takes quadratic time. */
const EMAIL = /[A-Za-z0-9._%+-]@((?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,})\b/g;
const URL_HOST = /\bhttps?:\/\/([^/\s"'<>:?#]+)/gi;

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const isDir = (p: string): boolean => existsSync(p) && statSync(p).isDirectory();

/** Sorted entries of `dir`, or [] when it does not exist. */
function entries(dir: string): string[] {
  return isDir(dir) ? readdirSync(dir).sort() : [];
}

/** Every file under `dir`, recursively, as POSIX paths relative to `dir`. */
function walk(dir: string, prefix = ""): string[] {
  return entries(dir).flatMap((name) => {
    const rel = prefix === "" ? name : `${prefix}/${name}`;
    return isDir(join(dir, name)) ? walk(join(dir, name), rel) : [rel];
  });
}

function readJson(file: string): { ok: true; value: unknown } | { ok: false; error: string } {
  try {
    return { ok: true, value: JSON.parse(readFileSync(file, "utf8")) };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/** C-04: every property in every emitted schema declares a known data class; there is no default. */
function lintDataClass(root: string, out: Violation[]): void {
  const distDir = join(root, "specs", "dist");
  const classSchema = readJson(join(distDir, `data-class${SCHEMA_SUFFIX}`));
  const known =
    classSchema.ok && isObject(classSchema.value) && Array.isArray(classSchema.value.enum)
      ? new Set(classSchema.value.enum.map(String))
      : new Set<string>();
  for (const name of entries(distDir).filter((n) => n.endsWith(SCHEMA_SUFFIX))) {
    const file = `specs/dist/${name}`;
    const schema = readJson(join(distDir, name));
    if (!schema.ok) {
      out.push({ rule: "data-class", file, message: `not JSON: ${schema.error}` });
      continue;
    }
    const visit = (node: unknown, pointer: string): void => {
      if (Array.isArray(node)) {
        for (const [i, n] of node.entries()) visit(n, `${pointer}/${i}`);
        return;
      }
      if (!isObject(node)) return;
      for (const [key, child] of Object.entries(node)) {
        const at = `${pointer}/${key}`;
        if (key === "properties" && isObject(child)) {
          for (const [prop, def] of Object.entries(child)) {
            const value = isObject(def) ? def[DATA_CLASS_KEY] : undefined;
            if (value === undefined) {
              out.push({
                rule: "data-class",
                file,
                message: `${at}/${prop} has no ${DATA_CLASS_KEY}`,
              });
            } else if (!known.has(String(value))) {
              out.push({
                rule: "data-class",
                file,
                message: `${at}/${prop} has unknown ${DATA_CLASS_KEY} ${JSON.stringify(value)}`,
              });
            }
          }
        }
        visit(child, at);
      }
    };
    visit(schema.value, "");
  }
}

/** Layout, JSON and expect-pair rules for one spec's fixture dir. */
function lintSpecFixtures(fixturesDir: string, id: string, out: Violation[]): void {
  const base = `specs/fixtures/${id}`;
  for (const version of entries(join(fixturesDir, id))) {
    const vPath = join(fixturesDir, id, version);
    if (!VERSION_DIR.test(version) || !isDir(vPath)) {
      out.push({
        rule: "fixture-layout",
        file: `${base}/${version}`,
        message: "a spec fixture dir holds only v<N> version dirs",
      });
      continue;
    }
    const kinds = entries(vPath);
    for (const kind of kinds.filter((k) => k !== "valid" && k !== "invalid")) {
      out.push({
        rule: "fixture-layout",
        file: `${base}/${version}/${kind}`,
        message: "a version dir holds only valid/ and invalid/",
      });
    }
    for (const kind of ["valid", "invalid"] as const) {
      const kPath = join(vPath, kind);
      const files = entries(kPath);
      const cases = files.filter((f) => f.endsWith(".json") && !f.endsWith(EXPECT_SUFFIX));
      if (cases.length === 0) {
        out.push({
          rule: "fixture-layout",
          file: `${base}/${version}/${kind}`,
          message: `${kind}/ needs at least one case .json`,
        });
      }
      for (const f of files) {
        const file = `${base}/${version}/${kind}/${f}`;
        if (!f.endsWith(".json") || isDir(join(kPath, f))) {
          out.push({ rule: "fixture-layout", file, message: "only .json files belong here" });
        } else if (kind === "valid" && f.endsWith(EXPECT_SUFFIX)) {
          out.push({ rule: "expect-pair", file, message: "valid cases carry no .expect.json" });
        } else if (kind === "invalid" && f.endsWith(EXPECT_SUFFIX)) {
          if (!files.includes(`${f.slice(0, -EXPECT_SUFFIX.length)}.json`)) {
            out.push({ rule: "expect-pair", file, message: "orphan .expect.json: no case file" });
          }
        } else if (kind === "invalid" && !files.includes(f.replace(/\.json$/, EXPECT_SUFFIX))) {
          out.push({
            rule: "expect-pair",
            file,
            message: "invalid case has no .expect.json sibling",
          });
        }
      }
    }
  }
}

/** C-28: e-mail and URL hosts in fixtures use reserved domains only, so no real address leaks in. */
function lintSyntheticPii(text: string, file: string, out: Violation[]): void {
  const hosts = [
    ...[...text.matchAll(EMAIL)].map((m) => ({ kind: "e-mail domain", host: m[1] ?? "" })),
    ...[...text.matchAll(URL_HOST)].map((m) => ({ kind: "URL host", host: m[1] ?? "" })),
  ];
  for (const { kind, host } of hosts) {
    if (!RESERVED_DOMAIN.test(host)) {
      out.push({
        rule: "synthetic-pii",
        file,
        message: `${kind} ${JSON.stringify(host)} is not reserved (use example.com or a .test domain)`,
      });
    }
  }
}

export interface LintResult {
  violations: Violation[];
  specs: number;
  fixtures: number;
}

/** Runs every rule; violations sorted by file, then rule, then message. */
export function lint(root: string): LintResult {
  const out: Violation[] = [];
  lintDataClass(root, out);
  const fixturesDir = join(root, "specs", "fixtures");
  const distIds = new Set(
    entries(join(root, "specs", "dist"))
      .filter((n) => n.endsWith(SCHEMA_SUFFIX))
      .map((n) => n.slice(0, -SCHEMA_SUFFIX.length)),
  );
  let specs = 0;
  let fixtures = 0;
  for (const name of entries(fixturesDir)) {
    if (NON_SPEC_DIRS.has(name) || !isDir(join(fixturesDir, name))) continue;
    specs++;
    fixtures += walk(join(fixturesDir, name)).filter((f) => f.endsWith(".json")).length;
    if (!distIds.has(name)) {
      out.push({
        rule: "fixture-spec",
        file: `specs/fixtures/${name}`,
        message: `no specs/dist/${name}${SCHEMA_SUFFIX}`,
      });
      continue; // one root cause, one report: its layout is moot until the spec exists
    }
    lintSpecFixtures(fixturesDir, name, out);
  }
  for (const rel of walk(fixturesDir)) {
    const file = `specs/fixtures/${rel}`;
    const path = join(fixturesDir, rel);
    if (rel.endsWith(".json")) {
      const parsed = readJson(path);
      if (!parsed.ok) out.push({ rule: "fixture-json", file, message: parsed.error });
    }
    lintSyntheticPii(readFileSync(path, "utf8"), file, out);
  }
  const key = (v: Violation) => [v.file, v.rule, v.message];
  out.sort((a, b) => {
    const [ka, kb] = [key(a), key(b)];
    for (let i = 0; i < ka.length; i++) {
      if (ka[i] !== kb[i]) return (ka[i] as string) < (kb[i] as string) ? -1 : 1;
    }
    return 0;
  });
  return { violations: out, specs, fixtures };
}

/** The violations alone. */
export function lintSpecs(root: string): Violation[] {
  return lint(root).violations;
}

export interface CliResult {
  code: number;
  out: string[];
}

/** `spec-lint`: one line per violation and exit 1, or a one-line summary and exit 0. */
export function runCli(_argv: readonly string[], root: string): CliResult {
  const { violations, specs, fixtures } = lint(root);
  if (violations.length > 0) {
    return { code: 1, out: violations.map((v) => `${v.file}: ${v.rule}: ${v.message}`) };
  }
  return { code: 0, out: [`spec-lint: ok (${specs} specs, ${fixtures} fixtures)`] };
}
