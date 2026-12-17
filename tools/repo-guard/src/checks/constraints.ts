// `constraints`: CONSTRAINTS.md is well formed and every enforcer it names exists.
// - `### C-NN — <title>` entries: C-01..C-NN contiguous (at least C-30), no duplicates, in order;
// - index table titles equal entry titles;
// - fields Rule, Why, Enforced by, Status, Sensitive paths are present (once any entry uses them);
// - Status is `enforced`, `stub (Pn)` or `review`;
// - every "Enforced by" target exists: depcruise rule, repo-guard command, ci job, workflow file,
//   biome rule, hook file, config file (`test` targets are counted, not resolved, until P1);
// - every dependency-cruiser rule named `C-NN-*` refers to a defined constraint.
// Inputs that do not exist yet (.dependency-cruiser.cjs, ci.yml, biome.json) are reported as notes.
import { COMMAND_NAMES } from "../commands.ts";
import { exists, readText } from "../fsutil.ts";
import { firstTable, headings, section, splitRow } from "../markdown.ts";
import {
  type CheckContext,
  type CheckResult,
  type Finding,
  missingInput,
  result,
} from "../types.ts";

export const CONSTRAINTS_FILE = "CONSTRAINTS.md";
export const DEPCRUISE_FILE = ".dependency-cruiser.cjs";
export const CI_FILE = ".github/workflows/ci.yml";
export const BIOME_FILE = "biome.json";
export const HOOKS_DIR = ".claude/hooks";
export const MIN_CONSTRAINTS = 30;
export const FIELDS = ["Rule", "Why", "Enforced by", "Status", "Sensitive paths"] as const;
export const ENFORCER_KINDS = [
  "depcruise",
  "repo-guard",
  "ci",
  "workflow",
  "biome",
  "hook",
  "config",
  "test",
  "review",
] as const;

export interface ConstraintSection {
  id: string;
  title: string;
  line: number;
  body: string;
}

/** Entries keyed by `### C-NN — title` headings (any level); falls back to table rows `| C-NN | title |`. */
export function parseConstraints(text: string): ConstraintSection[] {
  const lines = text.split(/\r?\n/);
  const hs = headings(lines);
  const ids = hs
    .map((h) => ({ h, m: /^\W*(C-\d{2})\b\s*(?:[\u2014\u2013:-]+\s*)?(.*)$/.exec(h.text) }))
    .filter((x): x is { h: (typeof hs)[number]; m: RegExpExecArray } => x.m !== null);
  if (ids.length > 0) {
    return ids.map(({ h, m }) => {
      const next = hs.find((x) => x.index > h.index && x.level <= h.level);
      const end = next ? next.index : lines.length;
      return {
        id: m[1] as string,
        title: (m[2] ?? "").trim(),
        line: h.index + 1,
        body: lines.slice(h.index, end).join("\n"),
      };
    });
  }
  const out: ConstraintSection[] = [];
  lines.forEach((line, i) => {
    if (!line.trim().startsWith("|")) return;
    const cells = splitRow(line);
    const m = /^\W*(C-\d{2})\W*$/.exec(cells[0] ?? "");
    if (m?.[1]) out.push({ id: m[1], title: cells[1] ?? "", line: i + 1, body: line });
  });
  return out;
}

/** `{ id -> title }` from the `## Index` table (first cell may be a link `[C-01](#…)`). */
export function parseIndex(text: string): Map<string, { title: string; line: number }> {
  const lines = text.split(/\r?\n/);
  const out = new Map<string, { title: string; line: number }>();
  const sec = section(lines, /^index\b/i);
  if (!sec) return out;
  const table = firstTable(lines, sec.start, sec.end);
  if (!table) return out;
  const titleCol = Math.max(
    0,
    table.headers.findIndex((h) => /^title$/i.test(h)),
  );
  for (const row of table.rows) {
    const id = /\bC-\d{2}\b/.exec(row.cells[0] ?? "")?.[0];
    if (id) out.set(id, { title: row.cells[titleCol === 0 ? 1 : titleCol] ?? "", line: row.line });
  }
  return out;
}

/** Rule names; template literals (`C-24-allowed-deps-${dir}`) become patterns. */
export function depcruiseRules(text: string): { names: Set<string>; patterns: RegExp[] } {
  const names = new Set<string>();
  const patterns: RegExp[] = [];
  for (const m of text.matchAll(/\bname\s*:\s*(['"`])((?:(?!\1).)+)/g)) {
    const raw = m[2] as string;
    const tpl = raw.indexOf("${");
    if (m[1] === "`" && tpl !== -1) {
      const prefix = raw.slice(0, tpl).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      patterns.push(new RegExp(`^${prefix}.+$`));
    } else {
      names.add(raw);
    }
  }
  return { names, patterns };
}

/** Kept for callers that only need literal names. */
export function depcruiseRuleNames(text: string): Set<string> {
  return depcruiseRules(text).names;
}

function ruleExists(rules: { names: Set<string>; patterns: RegExp[] }, ref: string): boolean {
  if (ref.endsWith("*")) {
    const prefix = ref.slice(0, -1);
    return (
      [...rules.names].some((n) => n.startsWith(prefix)) ||
      rules.patterns.some((p) => p.source.startsWith(`^${prefix}`))
    );
  }
  return rules.names.has(ref) || rules.patterns.some((p) => p.test(ref));
}

/** Job ids under `jobs:` in a workflow file (2-space indented keys). */
export function ciJobs(yaml: string): Set<string> {
  const out = new Set<string>();
  let inJobs = false;
  for (const line of yaml.split(/\r?\n/)) {
    if (/^jobs:\s*$/.test(line)) {
      inJobs = true;
      continue;
    }
    if (inJobs && /^\S/.test(line)) inJobs = false;
    const m = inJobs ? /^ {2}([A-Za-z0-9_-]+):\s*(#.*)?$/.exec(line) : null;
    if (m?.[1]) out.add(m[1]);
  }
  return out;
}

export interface Enforcer {
  kind: string;
  target: string;
  line: number;
}

/** Nested bullets under `- **Enforced by:**`: `  - <kind> \`<target>\` …`. */
export function parseEnforcers(s: ConstraintSection): Enforcer[] {
  const lines = s.body.split(/\r?\n/);
  const out: Enforcer[] = [];
  const start = lines.findIndex((l) => /enforced[ -]by/i.test(l) && /^\s*[-*]/.test(l));
  if (start === -1) return out;
  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i] ?? "";
    if (/^[-*]\s/.test(line) || /^#/.test(line)) break;
    const m = /^\s+[-*]\s+([a-z][a-z-]*)\s+`([^`]+)`/.exec(line);
    if (m?.[1] && m[2]) out.push({ kind: m[1], target: m[2], line: s.line + i });
  }
  return out;
}

export interface Inputs {
  depcruise?: string | undefined;
  ciYaml?: string | undefined;
  biome?: string | undefined;
  /** Repo-relative path existence. */
  fileExists?: (rel: string) => boolean;
}

// `C-05-host-no-agent-sdk`, wildcard `C-24-*`, placeholder `C-24-allowed-deps-<dir>` (= prefix).
const RULE_REF = /\bC-\d{2}-(?:[a-z0-9]+(?:-[a-z0-9]+)*(?:-\*|-<[^>\s]+>)?|\*)/g;
const GUARD_REF = /\brepo-guard\s+`?([a-z][a-z-]*)`?/g;
const norm = (s: string): string => s.replace(/`/g, "").replace(/\s+/g, " ").trim().toLowerCase();

export function checkConstraintsText(
  constraints: string,
  inputs: Inputs | string | undefined = {},
): { findings: Finding[]; notes: string[] } {
  const inp: Inputs =
    typeof inputs === "string" || inputs === undefined ? { depcruise: inputs } : inputs;
  const f: Finding[] = [];
  const notes: string[] = [];
  const sections = parseConstraints(constraints);
  if (sections.length === 0) {
    return {
      findings: [
        {
          file: CONSTRAINTS_FILE,
          message: "no constraints found (expected `### C-01 — <title>` headings)",
        },
      ],
      notes,
    };
  }

  // IDs: unique, contiguous, ordered.
  const seen = new Map<string, number>();
  let prevNum = 0;
  for (const s of sections) {
    const prev = seen.get(s.id);
    if (prev !== undefined)
      f.push({
        file: CONSTRAINTS_FILE,
        line: s.line,
        message: `duplicate ${s.id} (first at line ${prev})`,
        cids: [s.id],
      });
    else seen.set(s.id, s.line);
    const n = Number(s.id.slice(2));
    if (n < prevNum)
      f.push({
        file: CONSTRAINTS_FILE,
        line: s.line,
        message: `${s.id} is out of order`,
        cids: [s.id],
      });
    prevNum = Math.max(prevNum, n);
  }
  const max = Math.max(MIN_CONSTRAINTS, ...[...seen.keys()].map((id) => Number(id.slice(2))));
  for (let n = 1; n <= max; n++) {
    const id = `C-${String(n).padStart(2, "0")}`;
    if (!seen.has(id))
      f.push({
        file: CONSTRAINTS_FILE,
        message: `missing ${id} (IDs are contiguous; retire by marking, never by deleting)`,
        cids: [id],
      });
  }

  // Index titles.
  const index = parseIndex(constraints);
  if (index.size > 0) {
    for (const s of sections) {
      const row = index.get(s.id);
      if (!row)
        f.push({
          file: CONSTRAINTS_FILE,
          line: s.line,
          message: `${s.id} is not in the Index table`,
          cids: [s.id],
        });
      else if (s.title && norm(row.title) !== norm(s.title)) {
        f.push({
          file: CONSTRAINTS_FILE,
          line: row.line,
          message: `${s.id} index title "${row.title}" differs from entry title "${s.title}"`,
          cids: [s.id],
        });
      }
    }
    for (const [id, row] of index) {
      if (!seen.has(id))
        f.push({
          file: CONSTRAINTS_FILE,
          line: row.line,
          message: `Index lists ${id}, which has no entry`,
          cids: [id],
        });
    }
  }

  // Fields and status (only once the file uses the field layout).
  const fieldRe = (name: string): RegExp =>
    new RegExp(`\\*\\*${name}:?\\*\\*|^\\s*[-*]\\s*${name}\\s*:`, "im");
  const usesFields = sections.some((s) => fieldRe("Rule").test(s.body));
  const rules = inp.depcruise === undefined ? undefined : depcruiseRules(inp.depcruise);
  const jobs = inp.ciYaml === undefined ? undefined : ciJobs(inp.ciYaml);
  const fileExists = inp.fileExists;
  const unresolved = new Set<string>();
  let tests = 0;
  for (const s of sections) {
    if (usesFields) {
      for (const field of FIELDS) {
        if (!fieldRe(field).test(s.body))
          f.push({
            file: CONSTRAINTS_FILE,
            line: s.line,
            message: `${s.id} has no "${field}" field`,
            cids: [s.id],
          });
      }
      const status = /\*\*Status:?\*\*\s*:?\s*`?([^`\n.]+)`?/i.exec(s.body)?.[1]?.trim();
      if (status !== undefined && !/^(enforced|review|stub \(P\d\))(?![\w])/i.test(status)) {
        f.push({
          file: CONSTRAINTS_FILE,
          line: s.line,
          message: `${s.id} status "${status}" is not enforced, stub (Pn) or review`,
          cids: [s.id],
        });
      }
    } else if (
      sections.some((x) => /enforced[ -]by/i.test(x.body)) &&
      !/enforced[ -]by/i.test(s.body)
    ) {
      f.push({
        file: CONSTRAINTS_FILE,
        line: s.line,
        message: `${s.id} has no "Enforced by"`,
        cids: [s.id],
      });
    }

    for (const e of parseEnforcers(s)) {
      const at = { file: CONSTRAINTS_FILE, line: e.line, cids: [s.id] };
      switch (e.kind) {
        case "depcruise":
          if (rules && !ruleExists(rules, e.target))
            f.push({
              ...at,
              message: `${s.id} cites depcruise rule "${e.target}", not defined in ${DEPCRUISE_FILE}`,
            });
          if (!rules) unresolved.add(DEPCRUISE_FILE);
          break;
        case "repo-guard":
          if (!(COMMAND_NAMES as readonly string[]).includes(e.target))
            f.push({
              ...at,
              message: `${s.id} cites "repo-guard ${e.target}", which does not exist`,
            });
          break;
        case "ci":
          if (jobs && !jobs.has(e.target))
            f.push({
              ...at,
              message: `${s.id} cites ci job "${e.target}", not a job in ${CI_FILE}`,
            });
          if (!jobs) unresolved.add(CI_FILE);
          break;
        case "workflow":
          if (fileExists && !fileExists(`.github/workflows/${e.target}`))
            f.push({ ...at, message: `${s.id} cites workflow ${e.target}, which does not exist` });
          break;
        case "biome":
          if (inp.biome !== undefined && !inp.biome.includes(`"${e.target}"`))
            f.push({
              ...at,
              message: `${s.id} cites biome rule ${e.target}, not configured in ${BIOME_FILE}`,
            });
          if (inp.biome === undefined) unresolved.add(BIOME_FILE);
          break;
        case "hook":
          if (fileExists && !fileExists(`${HOOKS_DIR}/${e.target}`))
            f.push({
              ...at,
              message: `${s.id} cites hook ${e.target}, which does not exist in ${HOOKS_DIR}`,
            });
          break;
        case "config":
          if (fileExists && !fileExists(e.target))
            f.push({ ...at, message: `${s.id} cites config ${e.target}, which does not exist` });
          break;
        case "test":
          tests++;
          break;
        default:
          if (!(ENFORCER_KINDS as readonly string[]).includes(e.kind)) {
            f.push({
              ...at,
              message: `${s.id} enforcer kind "${e.kind}" is not one of ${ENFORCER_KINDS.join(", ")}`,
            });
          }
      }
    }
    for (const m of s.body.matchAll(GUARD_REF)) {
      const cmd = m[1] as string;
      if (!(COMMAND_NAMES as readonly string[]).includes(cmd)) {
        f.push({
          file: CONSTRAINTS_FILE,
          line: s.line,
          message: `${s.id} cites "repo-guard ${cmd}", which does not exist`,
          cids: [s.id],
        });
      }
    }
  }

  // depcruise rule references anywhere in the file (index rows included).
  if (rules) {
    const reported = new Set(f.map((x) => x.message));
    for (const m of constraints.matchAll(RULE_REF)) {
      const name = m[0].replace(/-<[^>]+>$/, "-*");
      if (ruleExists(rules, name)) continue;
      const msg = `cites depcruise rule "${name}", not defined in ${DEPCRUISE_FILE}`;
      if ([...reported].some((r) => r.endsWith(msg))) continue;
      reported.add(msg);
      const line = constraints.slice(0, m.index).split("\n").length;
      f.push({ file: CONSTRAINTS_FILE, line, message: msg, cids: [name.slice(0, 4)] });
    }
    for (const name of rules.names) {
      const m = /^(C-\d{2})-/.exec(name);
      if (m?.[1] && !seen.has(m[1]))
        f.push({
          file: DEPCRUISE_FILE,
          message: `rule "${name}" names ${m[1]}, which CONSTRAINTS.md does not define`,
        });
    }
  }

  // Biome rule table: rule names must be configured.
  if (inp.biome !== undefined) {
    const lines = constraints.split(/\r?\n/);
    const sec = section(lines, /^biome\b/i);
    const table = sec ? firstTable(lines, sec.start, sec.end) : undefined;
    for (const row of table?.rows ?? []) {
      const rule = /`([A-Za-z]+)`/.exec(row.cells[0] ?? "")?.[1];
      if (rule && !inp.biome.includes(`"${rule}"`))
        f.push({
          file: BIOME_FILE,
          message: `biome rule ${rule} required by CONSTRAINTS.md (line ${row.line}) is not configured`,
        });
    }
  }

  for (const u of unresolved) notes.push(`not resolved (missing ${u})`);
  notes.push(`${sections.length} constraints, ${tests} test enforcers (resolved from P1)`);
  return { findings: f, notes };
}

export function checkConstraints(ctx: CheckContext): CheckResult {
  const { root } = ctx;
  if (!exists(root, CONSTRAINTS_FILE)) return missingInput("constraints", ctx, CONSTRAINTS_FILE);
  const inputs: Inputs = {
    depcruise: readText(root, DEPCRUISE_FILE),
    ciYaml: readText(root, CI_FILE),
    biome: readText(root, BIOME_FILE),
    fileExists: (rel) => exists(root, rel),
  };
  const { findings, notes } = checkConstraintsText(readText(root, CONSTRAINTS_FILE) ?? "", inputs);
  if (ctx.strict) {
    for (const [file, v] of [
      [DEPCRUISE_FILE, inputs.depcruise],
      [CI_FILE, inputs.ciYaml],
      [BIOME_FILE, inputs.biome],
    ] as const) {
      if (v === undefined) findings.push({ file, message: `missing ${file} (--strict)` });
    }
  }
  return result("constraints", findings, notes);
}
