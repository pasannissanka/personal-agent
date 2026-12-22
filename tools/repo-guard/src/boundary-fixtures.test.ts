// WS03-P0-02: every boundary rule fires on a deliberate violation and stays scoped (ADR-0031: a guard
// without a failing fixture proves nothing). fixtures/boundaries/{depcruise,biome}/tree are repo-shaped
// mini trees; each file's first line is `// expect: <rule or biome category, ...> | none`, and an
// optional `// c-ids: C-NN, ...` line names C-IDs the CONSTRAINTS.md Biome table cannot supply. The
// suite copies each tree to a temp dir with the REAL .dependency-cruiser.cjs / biome.json and runs each
// tool once. Nothing is written into the repo. WS03-P0-04: Biome GritQL plugin diagnostics all have
// category `plugin`; a case names one as `plugin/<name>`, from the `hn/<name>:` message prefix.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { isAbsolute, join, sep } from "node:path";
import { after, before, describe, it } from "node:test";
import { fixture, REPO_ROOT } from "./testutil.ts";

interface Case {
  /** Path relative to the tree root, with forward slashes (matches tool output). */
  file: string;
  /** Expected rule names / categories; empty for `expect: none`. */
  expect: string[];
  /** Code lines (comment lines dropped), for coverage checks on what a case actually uses. */
  body: string;
  /** C-IDs from an optional `// c-ids:` header line. */
  cIds: string[];
}

const EXPECT_LINE = /^\/\/ expect: (.+)$/;
const C_IDS_LINE = /^\/\/ c-ids: (.+)$/;
const CODE_FILE = /\.[cm]?[jt]sx?$/;
const TEST_FILE = /\.test\.[cm]?[jt]sx?$/;
const C_ID = /C-\d\d/g;

function loadCases(root: string): { cases: Case[]; malformed: string[] } {
  const cases: Case[] = [];
  const malformed: string[] = [];
  const entries = readdirSync(root, { recursive: true, encoding: "utf8" }).sort();
  for (const entry of entries) {
    const file = entry.split(sep).join("/");
    const abs = join(root, entry);
    if (!CODE_FILE.test(file) || !statSync(abs).isFile()) continue;
    const lines = readFileSync(abs, "utf8").split(/\r?\n/);
    const raw = EXPECT_LINE.exec(lines[0] ?? "")?.[1]?.trim();
    if (raw === undefined) {
      malformed.push(file);
      continue;
    }
    const expect =
      raw === "none"
        ? []
        : raw
            .split(",")
            .map((s) => s.trim())
            .filter((s) => s.length > 0);
    const body = lines.filter((l) => !l.trimStart().startsWith("//")).join("\n");
    const cIds = lines.flatMap((l) =>
      [...(C_IDS_LINE.exec(l)?.[1] ?? "").matchAll(C_ID)].map(String),
    );
    cases.push({ file, expect, body, cIds });
  }
  return { cases, malformed };
}

const sorted = (xs: Iterable<string>): string[] => [...new Set(xs)].sort();
const under = (file: string, prefix: string): boolean => file.startsWith(prefix);

// ---------------------------------------------------------------------------------------------
// dependency-cruiser
// ---------------------------------------------------------------------------------------------

const DEPCRUISE_TREE = fixture("boundaries", "depcruise", "tree");
const DEPCRUISE_MODULES = fixture("boundaries", "depcruise", "modules");
const DEPCRUISE_BIN = join(
  REPO_ROOT,
  "node_modules",
  "dependency-cruiser",
  "bin",
  "dependency-cruiser.mjs",
);
/**
 * The roots `pnpm boundaries` cruises, read from the root package.json `boundaries` script
 * (`depcruise <roots...> --config ...`), so the fixtures exercise exactly what CI runs.
 */
function boundariesRoots(): string[] {
  const pkg = JSON.parse(readFileSync(join(REPO_ROOT, "package.json"), "utf8")) as {
    scripts?: Record<string, string>;
  };
  const tokens = (pkg.scripts?.boundaries ?? "").trim().split(/\s+/);
  if (tokens[0] !== "depcruise") return [];
  const roots: string[] = [];
  for (const t of tokens.slice(1)) {
    if (t.startsWith("-")) break;
    roots.push(t);
  }
  return roots;
}
const TSCONFIG = {
  compilerOptions: {
    allowImportingTsExtensions: true,
    noEmit: true,
    module: "nodenext",
    moduleResolution: "nodenext",
  },
};

interface Violation {
  from: string;
  to: string;
  rule: { name: string };
}
interface CruiseOutput {
  summary: { violations: Violation[]; error: number; advisedExitCode?: number };
  modules: Array<{ source: string }>;
}

describe("boundary fixtures: dependency-cruiser", () => {
  const { cases, malformed } = loadCases(DEPCRUISE_TREE);
  const cruiseRoots = boundariesRoots();
  let tmp = "";
  let cruise: CruiseOutput | undefined;
  let cruiseError = "";

  before(() => {
    tmp = mkdtempSync(join(tmpdir(), "repo-guard-boundaries-dc-"));
    cpSync(DEPCRUISE_TREE, tmp, { recursive: true });
    cpSync(DEPCRUISE_MODULES, join(tmp, "node_modules"), { recursive: true });
    cpSync(join(REPO_ROOT, ".dependency-cruiser.cjs"), join(tmp, ".dependency-cruiser.cjs"));
    mkdirSync(join(tmp, "apps", "host"), { recursive: true });
    cpSync(
      join(REPO_ROOT, "apps", "host", "deps.allowlist.json"),
      join(tmp, "apps", "host", "deps.allowlist.json"),
    );
    writeFileSync(join(tmp, "tsconfig.json"), JSON.stringify(TSCONFIG));
    const roots = cruiseRoots.filter((r) => existsSync(join(tmp, r)));
    if (roots.length === 0) {
      cruiseError = "no `depcruise <roots>` found in the root package.json `boundaries` script";
      return;
    }
    const r = spawnSync(
      process.execPath,
      [DEPCRUISE_BIN, ...roots, "--config", ".dependency-cruiser.cjs", "--output-type", "json"],
      { cwd: tmp, encoding: "utf8", maxBuffer: 1 << 28 },
    );
    try {
      cruise = JSON.parse(r.stdout) as CruiseOutput;
    } catch {
      cruiseError = `depcruise produced no JSON (status ${r.status}): ${r.stderr || r.error}`;
    }
  });

  after(() => {
    if (tmp) rmSync(tmp, { recursive: true, force: true });
  });

  const result = (): CruiseOutput => {
    assert.ok(cruise, cruiseError);
    return cruise;
  };

  it("every case file starts with `// expect: <rule, ...> | none`", () => {
    assert.deepEqual(malformed, []);
    assert.ok(cases.length > 0, "no depcruise cases found");
  });

  it("`pnpm boundaries` cruises every root the fixture tree uses", () => {
    const treeRoots = readdirSync(DEPCRUISE_TREE, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name);
    assert.deepEqual(
      sorted(treeRoots.filter((r) => !cruiseRoots.includes(r))),
      [],
      `package.json "boundaries" cruises only [${cruiseRoots.join(", ")}]`,
    );
  });

  it("the cruise reports errors, so `pnpm boundaries` exits non-zero", () => {
    // The err reporter (pnpm boundaries' default) exits with advisedExitCode ?? summary.error.
    const { summary } = result();
    assert.ok((summary.advisedExitCode ?? summary.error) > 0, "expected a non-zero exit code");
  });

  it("every forbidden rule in .dependency-cruiser.cjs (C-NN-*, generated C-24-allowed-deps-*, no-circular) has a violating case", () => {
    const config = createRequire(import.meta.url)(join(REPO_ROOT, ".dependency-cruiser.cjs")) as {
      forbidden: Array<{ name?: string }>;
    };
    const ruleNames = config.forbidden.map((f) => f.name ?? "");
    assert.ok(
      ruleNames.some((n) => /^C-\d\d-/.test(n)),
      "no C-NN rules found in the config",
    );
    assert.ok(ruleNames.includes("no-circular"), "no-circular is missing from the config");
    assert.deepEqual(
      ruleNames.filter((n) => n === ""),
      [],
      "every forbidden rule needs a name",
    );
    const expected = new Set(cases.flatMap((c) => c.expect));
    assert.deepEqual(
      ruleNames.filter((n) => !expected.has(n)),
      [],
      "rules without a deliberate-violation case",
    );
    const known = new Set(ruleNames);
    assert.deepEqual(
      sorted([...expected].filter((n) => !known.has(n))),
      [],
      "cases expect rule names that are not in the config",
    );
  });

  for (const c of cases) {
    const label = c.expect.length > 0 ? c.expect.join(", ") : "none";
    it(`${c.file} -> ${label}`, () => {
      const out = result();
      assert.ok(
        out.modules.some((m) => m.source === c.file),
        `${c.file} was not cruised, so its expectation proves nothing`,
      );
      const hits = out.summary.violations.filter((v) => v.from === c.file);
      assert.deepEqual(
        sorted(hits.map((v) => v.rule.name)),
        sorted(c.expect),
        `${c.file}: violations were [${hits.map((v) => `${v.rule.name} -> ${v.to}`).join("; ")}]`,
      );
    });
  }
});

// ---------------------------------------------------------------------------------------------
// Biome
// ---------------------------------------------------------------------------------------------

const BIOME_TREE = fixture("boundaries", "biome", "tree");
const BIOME_BIN = join(REPO_ROOT, "node_modules", "@biomejs", "biome", "bin", "biome");

/** Biome rule name (as written in CONSTRAINTS.md) -> diagnostic category. */
const CATEGORY: Record<string, string> = {
  noRestrictedGlobals: "lint/style/noRestrictedGlobals",
  noRestrictedImports: "lint/style/noRestrictedImports",
  noConsole: "lint/suspicious/noConsole",
  noGlobalEval: "lint/security/noGlobalEval",
};
/** Only boundary categories are compared; recommended-preset noise on fixtures is ignored. */
const BOUNDARY_CATEGORIES = new Set(Object.values(CATEGORY));

interface BiomeDiagnostic {
  category?: string;
  message?: unknown;
  location?: { path?: string };
}
interface BiomeOutput {
  summary: { changed: number; unchanged: number };
  diagnostics: BiomeDiagnostic[];
}

// Every plugin message starts `hn/<name>:`. A plugin that fails at runtime reports
// `<name> errored: ...` once per file and matches nothing, so it maps to PLUGIN_ERRORED.
const PLUGIN_MESSAGE = /^hn\/([a-z][a-z-]*):/;
const PLUGIN_ERRORED = "plugin/<errored>";
const messageText = (d: BiomeDiagnostic): string =>
  typeof d.message === "string" ? d.message : JSON.stringify(d.message ?? "");
function categoryOf(d: BiomeDiagnostic): string {
  if (d.category !== "plugin") return d.category ?? "";
  const name = PLUGIN_MESSAGE.exec(messageText(d))?.[1];
  return name ? `plugin/${name}` : PLUGIN_ERRORED;
}
const isBoundaryCategory = (c: string): boolean =>
  BOUNDARY_CATEGORIES.has(c) || c.startsWith("plugin/");

/** What a control case must contain to exercise a plugin's exemption. */
const PLUGIN_TRIGGER: Record<string, RegExp> = {
  "global-object": /\b(?:globalThis|global|self)\b/,
  "bun-spawn": /\bBun\b|from "bun"/,
  "host-global-egress":
    /\b(?:globalThis|global|self)\??\.(?:fetch|WebSocket|XMLHttpRequest|EventSource)\b/,
  "host-global-bun": /\b(?:globalThis|global|self)\??\.Bun\b/,
};
/** Plugins that must keep the exemptions of the host noRestrictedGlobals row for one global. */
const PLUGIN_MIRRORS: Record<string, string> = {
  "host-global-egress": "fetch",
  "host-global-bun": "Bun",
};
const HOST_SRC = "apps/host/src/";

interface PluginScope {
  name: string;
  include: string[];
  except: string[];
}
interface PluginRow extends PluginScope {
  cIds: string[];
}

/** Plugins biome.json registers (top level: every file; overrides: their `includes`). */
function registeredPlugins(config: Record<string, unknown>): PluginScope[] {
  const out: PluginScope[] = [];
  const add = (plugins: unknown, includes: string[]): void => {
    for (const p of Array.isArray(plugins) ? plugins : []) {
      const name = /([^/\\]+)\.grit$/.exec(String(p))?.[1] ?? String(p);
      out.push({
        name,
        include: sorted(includes.filter((g) => !g.startsWith("!")).map(toPrefix)),
        except: sorted(includes.filter((g) => g.startsWith("!")).map((g) => toPrefix(g.slice(1)))),
      });
    }
  };
  add(config.plugins, ["**"]);
  const overrides = Array.isArray(config.overrides) ? config.overrides : [];
  for (const o of overrides as Array<{ plugins?: unknown; includes?: string[] }>) {
    add(o.plugins, o.includes ?? ["**"]);
  }
  return out;
}

/** Point the temp copy's plugin paths at the repo, so the temp tree holds only case files. */
function absolutePluginPaths(config: Record<string, unknown>): void {
  const abs = (list: unknown): unknown =>
    Array.isArray(list)
      ? list.map((p) =>
          typeof p === "string" && !isAbsolute(p) ? join(REPO_ROOT, p).split(sep).join("/") : p,
        )
      : list;
  if (config.plugins !== undefined) config.plugins = abs(config.plugins);
  const overrides = Array.isArray(config.overrides) ? config.overrides : [];
  for (const o of overrides as Array<{ plugins?: unknown }>) {
    if (o.plugins !== undefined) o.plugins = abs(o.plugins);
  }
}

interface BiomeRow {
  rule: string;
  /** Path prefixes the row applies to ("" = all). */
  include: string[];
  /** Path prefixes exempt from the row. */
  except: string[];
  /** Backticked settings (globals); empty when the setting is just a level such as `error`. */
  settings: string[];
  excludesTests: boolean;
  /** C-IDs from the row's C-IDs column. */
  cIds: string[];
}

/** What a case must contain to exercise a row whose setting is just a level (no backticked names). */
const TRIGGER: Record<string, RegExp> = {
  noConsole: /\bconsole\./,
  noGlobalEval: /\beval\(/,
};

const usesSetting = (c: Case, setting: string): boolean =>
  new RegExp(`\\b${setting}\\b`).test(c.body);
const rowExempts = (row: BiomeRow, file: string): boolean => row.except.some((e) => under(file, e));
const rowCovers = (row: BiomeRow, file: string): boolean => row.include.some((p) => under(file, p));
/** The case uses something the row bans (one of its globals/modules, or its trigger). */
const rowUsedBy = (row: BiomeRow, c: Case): boolean =>
  row.settings.length > 0
    ? row.settings.some((s) => usesSetting(c, s))
    : (TRIGGER[row.rule]?.test(c.body) ?? false);

const pluginCovers = (p: PluginScope, file: string): boolean =>
  p.include.some((i) => under(file, i)) && !p.except.some((e) => under(file, e));
const pluginExempts = (p: PluginScope, file: string): boolean =>
  p.include.some((i) => under(file, i)) && p.except.some((e) => under(file, e));

/** C-IDs a Biome case proves: rows it violates, rows whose exemption it controls, plus `// c-ids:`. */
function biomeCaseCIds(c: Case, rows: BiomeRow[], plugins: PluginRow[]): string[] {
  const ids = [...c.cIds];
  for (const p of plugins) {
    const violates = c.expect.includes(`plugin/${p.name}`) && pluginCovers(p, c.file);
    const controls =
      !c.expect.includes(`plugin/${p.name}`) &&
      pluginExempts(p, c.file) &&
      (PLUGIN_TRIGGER[p.name]?.test(c.body) ?? false);
    if (violates || controls) ids.push(...p.cIds);
  }
  for (const row of rows) {
    const category = CATEGORY[row.rule];
    if (!category || !rowCovers(row, c.file) || !rowUsedBy(row, c)) continue;
    const exempt = rowExempts(row, c.file);
    if (c.expect.includes(category) && !exempt) ids.push(...row.cIds);
    if (c.expect.length === 0 && (exempt || (row.excludesTests && TEST_FILE.test(c.file)))) {
      ids.push(...row.cIds);
    }
  }
  return sorted(ids);
}

const ticks = (s: string): string[] => [...s.matchAll(/`([^`]+)`/g)].map((m) => m[1] ?? "");

function expandBraces(p: string): string[] {
  const m = /^(.*)\{([^}]+)\}(.*)$/.exec(p);
  if (!m) return [p];
  const [, head = "", alts = "", tail = ""] = m;
  return alts.split(",").flatMap((a) => expandBraces(`${head}${a.trim()}${tail}`));
}

const toPrefix = (p: string): string => {
  const stripped = p.replace(/\*\*$/, "");
  return stripped.endsWith("/") || stripped === "" ? stripped : `${stripped}/`;
};

/** A Paths cell: backticked include globs ("all" when none), then `except` and exempt dirs. */
function parsePaths(paths: string): { include: string[]; except: string[] } {
  const [incPart = "", excPart = ""] = paths.split(/\bexcept\b/);
  const incTicks = ticks(incPart).flatMap(expandBraces);
  const include = incTicks.length > 0 ? incTicks.map(toPrefix) : [""];
  const except = ticks(excPart)
    .flatMap(expandBraces)
    .flatMap((e) =>
      /^(?:apps|packages|tools)\//.test(e) ? [toPrefix(e)] : include.map((p) => toPrefix(p + e)),
    );
  return { include, except };
}

/** Table rows (cells) of the "Biome configuration these constraints require" section. */
function biomeSectionRows(md: string): string[][] {
  const heading = "## Biome configuration these constraints require";
  const start = md.indexOf(heading);
  assert.ok(start >= 0, `CONSTRAINTS.md has no "${heading}" section`);
  const rest = md.slice(start + heading.length);
  const next = rest.search(/\n(?:---|## )/);
  const section = next >= 0 ? rest.slice(0, next) : rest;
  return section
    .split(/\r?\n/)
    .filter((line) => line.startsWith("|"))
    .map((line) =>
      line
        .split("|")
        .slice(1, -1)
        .map((c) => c.trim()),
    );
}

/** Parse the rule table of that section (first cell a backticked Biome rule name). */
function parseBiomeTable(md: string): BiomeRow[] {
  const rows: BiomeRow[] = [];
  for (const cells of biomeSectionRows(md)) {
    const rule = /^`(\w+)`$/.exec(cells[0] ?? "")?.[1];
    if (!rule) continue; // header, separator or plugin row
    const paths = cells[1] ?? "";
    rows.push({
      rule,
      ...parsePaths(paths),
      settings: ticks(cells[2] ?? ""),
      excludesTests: /excluding tests/i.test(paths),
      cIds: [...(cells[3] ?? "").matchAll(C_ID)].map(String),
    });
  }
  assert.ok(rows.length > 0, "no rows parsed from the Biome table");
  return rows;
}

/** Parse the plugin table of that section (first cell a backticked `<name>.grit`). */
function parsePluginTable(md: string): PluginRow[] {
  const rows: PluginRow[] = [];
  for (const cells of biomeSectionRows(md)) {
    const name = /^`(?:[^`]*\/)?([a-z][a-z-]*)\.grit`$/.exec(cells[0] ?? "")?.[1];
    if (!name) continue;
    const { include, except } = parsePaths(cells[1] ?? "");
    rows.push({
      name,
      include: sorted(include),
      except: sorted(except),
      cIds: [...(cells[3] ?? "").matchAll(C_ID)].map(String),
    });
  }
  return rows;
}

describe("boundary fixtures: Biome", () => {
  const { cases, malformed } = loadCases(BIOME_TREE);
  const constraintsMd = readFileSync(join(REPO_ROOT, "CONSTRAINTS.md"), "utf8");
  const rows = parseBiomeTable(constraintsMd);
  const pluginRows = parsePluginTable(constraintsMd);
  const repoConfig = JSON.parse(readFileSync(join(REPO_ROOT, "biome.json"), "utf8")) as Record<
    string,
    unknown
  >;
  const plugins = registeredPlugins(repoConfig);
  let tmp = "";
  let lint: BiomeOutput | undefined;
  let lintStatus: number | null = null;
  let lintError = "";

  before(() => {
    tmp = mkdtempSync(join(tmpdir(), "repo-guard-boundaries-biome-"));
    cpSync(BIOME_TREE, tmp, { recursive: true });
    // The temp dir is not a git repo: switch VCS integration off in the temp copy only.
    const config = JSON.parse(readFileSync(join(REPO_ROOT, "biome.json"), "utf8")) as Record<
      string,
      unknown
    >;
    config.vcs = { enabled: false };
    absolutePluginPaths(config);
    writeFileSync(join(tmp, "biome.json"), JSON.stringify(config, null, 2));
    const r = spawnSync(
      process.execPath,
      [BIOME_BIN, "lint", "--reporter=json", "--max-diagnostics=none", "."],
      { cwd: tmp, encoding: "utf8", maxBuffer: 1 << 28 },
    );
    lintStatus = r.status;
    try {
      lint = JSON.parse(r.stdout) as BiomeOutput;
    } catch {
      lintError = `biome produced no JSON (status ${r.status}): ${r.stderr || r.error}`;
    }
  });

  after(() => {
    if (tmp) rmSync(tmp, { recursive: true, force: true });
  });

  const result = (): BiomeOutput => {
    assert.ok(lint, lintError);
    return lint;
  };

  const categoriesFor = (file: string): string[] =>
    sorted(
      result()
        .diagnostics.filter((d) => (d.location?.path ?? "").split("\\").join("/") === file)
        .map(categoryOf)
        .filter(isBoundaryCategory),
    );

  it("every case file starts with `// expect: <category, ...> | none`", () => {
    assert.deepEqual(malformed, []);
    assert.ok(cases.length > 0, "no biome cases found");
  });

  it("biome lint exits non-zero on the fixture tree, so `pnpm lint` would fail", () => {
    result();
    assert.notEqual(lintStatus, 0);
  });

  it("biome processed exactly the case files plus the temp biome.json (no `none` case is vacuous)", () => {
    // A case biome silently skipped would pass as `none`; the count proves every file was linted.
    const { summary } = result();
    assert.equal(
      summary.changed + summary.unchanged,
      cases.length + 1,
      `biome processed ${summary.changed + summary.unchanged} files; expected ${cases.length} cases + biome.json`,
    );
  });

  it("every Biome case maps to at least one C-ID", () => {
    assert.deepEqual(
      cases.filter((c) => biomeCaseCIds(c, rows, pluginRows).length === 0).map((c) => c.file),
      [],
      "add a CONSTRAINTS.md table row or a `// c-ids:` header",
    );
  });

  it("every row and setting of the CONSTRAINTS.md Biome table has a case, plus a control per exemption", () => {
    const missing: string[] = [];
    for (const row of rows) {
      const category = CATEGORY[row.rule];
      if (!category) {
        missing.push(`${row.rule}: unknown Biome rule; add its category to CATEGORY`);
        continue;
      }
      const exempt = (f: string): boolean => rowExempts(row, f);
      const uses = usesSetting;
      for (const prefix of row.include) {
        const settings = row.settings.length > 0 ? row.settings : [""];
        for (const setting of settings) {
          const found = cases.some(
            (c) =>
              under(c.file, prefix) &&
              !exempt(c.file) &&
              c.expect.includes(category) &&
              (setting === "" || uses(c, setting)),
          );
          if (!found) missing.push(`${row.rule} ${setting || "(on)"} in ${prefix || "<all>"}`);
        }
      }
      for (const ex of row.except) {
        const found = cases.some(
          (c) => under(c.file, ex) && c.expect.length === 0 && rowUsedBy(row, c),
        );
        if (!found) missing.push(`${row.rule}: control (expect: none) under exempt ${ex}`);
      }
      if (row.excludesTests) {
        const found = cases.some(
          (c) =>
            TEST_FILE.test(c.file) &&
            c.expect.length === 0 &&
            rowCovers(row, c.file) &&
            rowUsedBy(row, c),
        );
        if (!found) missing.push(`${row.rule}: control (expect: none) for a test file`);
      }
    }
    assert.deepEqual(missing, []);
  });

  it("the host noRestrictedImports override has a case per banned module and a launcher control", () => {
    const category = CATEGORY.noRestrictedImports ?? "";
    const missing: string[] = [];
    for (const mod of ["node:child_process", "child_process", "bun"]) {
      const imports = (c: Case): boolean => c.body.includes(`from "${mod}"`);
      const violation = cases.some(
        (c) =>
          under(c.file, "apps/host/src/") &&
          !under(c.file, "apps/host/src/launcher/") &&
          c.expect.includes(category) &&
          imports(c),
      );
      if (!violation) missing.push(`violation importing "${mod}" outside launcher/`);
    }
    const control = cases.some(
      (c) =>
        under(c.file, "apps/host/src/launcher/") &&
        c.expect.length === 0 &&
        c.body.includes("from "),
    );
    if (!control) missing.push("launcher/ control (expect: none)");
    assert.deepEqual(missing, []);
  });

  it("no Biome plugin errored on the fixture tree (an erroring plugin matches nothing)", () => {
    const errored = result()
      .diagnostics.filter((d) => categoryOf(d) === PLUGIN_ERRORED)
      .map((d) => `${d.location?.path ?? "?"}: ${messageText(d)}`);
    assert.deepEqual(sorted(errored), []);
  });

  it("every plugin biome.json registers has a CONSTRAINTS.md plugin row with the same paths, and vice versa", () => {
    assert.ok(plugins.length > 0, "biome.json registers no plugins");
    assert.deepEqual(
      sorted(plugins.map((p) => p.name)).length,
      plugins.length,
      "a plugin is registered more than once",
    );
    const fromConfig = plugins
      .map((p) => `${p.name}: ${p.include.join(" ")} except ${p.except.join(" ")}`)
      .sort();
    const fromTable = pluginRows
      .map((p) => `${p.name}: ${p.include.join(" ")} except ${p.except.join(" ")}`)
      .sort();
    assert.deepEqual(fromTable, fromConfig);
    assert.deepEqual(
      pluginRows.filter((p) => p.cIds.length === 0).map((p) => p.name),
      [],
      "plugin rows without C-IDs",
    );
  });

  it("the host global-object plugins keep the host noRestrictedGlobals exemptions", () => {
    const drift: string[] = [];
    for (const [name, banned] of Object.entries(PLUGIN_MIRRORS)) {
      const plugin = plugins.find((p) => p.name === name);
      const row = rows.find(
        (r) =>
          r.rule === "noRestrictedGlobals" &&
          r.settings.includes(banned) &&
          r.include.includes(HOST_SRC),
      );
      if (!plugin || !row) {
        drift.push(`${name}: plugin or host noRestrictedGlobals \`${banned}\` row missing`);
        continue;
      }
      const want = `${HOST_SRC} except ${sorted(row.except).join(" ")}`;
      const got = `${plugin.include.join(" ")} except ${plugin.except.join(" ")}`;
      if (want !== got) drift.push(`${name}: scope ${got}, want ${want}`);
    }
    assert.deepEqual(drift, []);
  });

  it("every plugin has a violating case in each path it covers and a control under each exemption", () => {
    const missing: string[] = [];
    for (const p of plugins) {
      const category = `plugin/${p.name}`;
      const trigger = PLUGIN_TRIGGER[p.name];
      if (!trigger) {
        missing.push(`${p.name}: no PLUGIN_TRIGGER entry`);
        continue;
      }
      for (const prefix of p.include) {
        const found = cases.some(
          (c) => under(c.file, prefix) && pluginCovers(p, c.file) && c.expect.includes(category),
        );
        if (!found) missing.push(`${category} in ${prefix || "<all>"}`);
      }
      for (const ex of p.except) {
        const found = cases.some(
          (c) => under(c.file, ex) && !c.expect.includes(category) && trigger.test(c.body),
        );
        if (!found) missing.push(`${category}: control under exempt ${ex}`);
      }
    }
    assert.deepEqual(missing, []);
  });

  it("Bun.spawn fails lint in every directory exempt from the Bun global ban", () => {
    const bunSpawn = plugins.find((p) => p.name === "bun-spawn");
    assert.ok(bunSpawn, "bun-spawn plugin is not registered");
    const exempt = sorted(
      rows
        .filter((r) => r.rule === "noRestrictedGlobals" && r.settings.includes("Bun"))
        .flatMap((r) => r.except)
        .filter((e) => pluginCovers(bunSpawn, e)),
    );
    assert.ok(exempt.length > 0, "no Bun-exempt directories parsed");
    const missing = exempt.filter(
      (e) =>
        !cases.some(
          (c) =>
            under(c.file, e) &&
            c.expect.includes("plugin/bun-spawn") &&
            /\bBun\.spawn(?:Sync)?\(/.test(c.body),
        ),
    );
    assert.deepEqual(missing, []);
  });

  for (const c of cases) {
    const label = c.expect.length > 0 ? c.expect.join(", ") : "none";
    const ids = biomeCaseCIds(c, rows, pluginRows);
    it(`${c.file} -> ${label} [${ids.join(", ") || "no C-ID"}]`, () => {
      assert.deepEqual(categoriesFor(c.file), sorted(c.expect), `${c.file}: boundary diagnostics`);
    });
  }
});
