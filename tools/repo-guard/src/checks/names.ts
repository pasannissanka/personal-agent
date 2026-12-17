// `names`: retired names must not appear outside exempt paths.
// Source of truth: docs/glossary.md, section "Retired names", table column "Pattern".
import { exists, listFiles, readText } from "../fsutil.ts";
import { matchAny } from "../glob.ts";
import { codeSpans, firstTable, section, stripAllowBlocks } from "../markdown.ts";
import {
  type CheckContext,
  type CheckResult,
  type Finding,
  missingInput,
  result,
} from "../types.ts";

export const GLOSSARY = "docs/glossary.md";

export const NAMES_EXEMPT: readonly string[] = [
  "docs/glossary.md",
  "docs/adr/**",
  "**/CHANGELOG.md",
  "LICENSE",
  "NOTICE",
  "tools/repo-guard/fixtures/**",
  ".claude/council/**",
  "specs/dist/**",
  "pnpm-lock.yaml",
  "Cargo.lock",
];

export interface RetiredName {
  source: string;
  re: RegExp;
  replacement?: string;
  line: number;
}

function toRegExp(src: string, caseSensitive: boolean): RegExp {
  const slashed = /^\/(.+)\/([a-z]*)$/.exec(src);
  if (slashed?.[1] !== undefined) {
    const flags = (slashed[2] ?? "").replace(/[gy]/g, "");
    try {
      return new RegExp(slashed[1], flags);
    } catch {
      /* fall through to literal */
    }
  }
  const flags = caseSensitive ? "" : "i";
  try {
    return new RegExp(src, flags);
  } catch {
    return new RegExp(src.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), flags);
  }
}

/** Parse the Retired names table. Throws when the section, table or Pattern column is missing. */
export function parseRetired(glossary: string): RetiredName[] {
  const lines = glossary.split(/\r?\n/);
  const sec = section(lines, /^retired names\b/i);
  if (!sec) throw new Error(`${GLOSSARY}: no "## Retired names" section`);
  const table = firstTable(lines, sec.start, sec.end);
  if (!table) throw new Error(`${GLOSSARY}: "Retired names" has no table`);
  const col = table.headers.findIndex((h) => /^\W*pattern/i.test(h));
  if (col === -1) throw new Error(`${GLOSSARY}: "Retired names" table has no "Pattern" column`);
  const caseCol = table.headers.findIndex((h) => /\b(case|flags?)\b/i.test(h));
  const replCol = table.headers.findIndex(
    (h) => /(current|replacement|use instead|use|now)/i.test(h) && !/pattern/i.test(h),
  );
  const out: RetiredName[] = [];
  for (const row of table.rows) {
    const cell = row.cells[col] ?? "";
    if (!cell.trim()) continue;
    const caseCell = caseCol >= 0 ? (row.cells[caseCol] ?? "") : row.cells.join(" ");
    const caseSensitive =
      /\bcase[- ]sensitive\b/i.test(caseCell) ||
      (caseCol >= 0 && /^\s*(cs|sensitive|exact)\s*$/i.test(caseCell));
    const spans = codeSpans(cell);
    const sources = spans.length > 0 ? spans : [cell.trim()];
    const replacement =
      replCol >= 0
        ? row.cells[replCol]
            ?.replace(/`/g, "")
            .replace(/\(?\bcase[- ]sensitive\b\)?/i, "")
            .trim()
        : undefined;
    for (const source of sources) {
      const entry: RetiredName = { source, re: toRegExp(source, caseSensitive), line: row.line };
      if (replacement) entry.replacement = replacement;
      out.push(entry);
    }
  }
  if (out.length === 0) throw new Error(`${GLOSSARY}: "Retired names" table has no patterns`);
  return out;
}

export function scanText(file: string, text: string, retired: readonly RetiredName[]): Finding[] {
  const findings: Finding[] = [];
  const lines = stripAllowBlocks(text.split(/\r?\n/));
  lines.forEach((line, i) => {
    for (const r of retired) {
      if (r.re.test(line)) {
        const use = r.replacement ? `; use ${r.replacement}` : "";
        findings.push({
          file,
          line: i + 1,
          message: `retired name /${r.source}/${use} (see ${GLOSSARY} "Retired names"; wrap a deliberate mention in <!-- naming-lint:allow --> ... <!-- naming-lint:end -->)`,
        });
      }
    }
  });
  return findings;
}

export function checkNames(ctx: CheckContext): CheckResult {
  const { root } = ctx;
  if (!exists(root, GLOSSARY)) return missingInput("names", ctx, GLOSSARY);
  let retired: RetiredName[];
  try {
    retired = parseRetired(readText(root, GLOSSARY) ?? "");
  } catch (e) {
    return result("names", [{ file: GLOSSARY, message: (e as Error).message }]);
  }
  const files = (ctx.files ?? listFiles(root)).filter((f) => !matchAny(NAMES_EXEMPT, f));
  const findings: Finding[] = [];
  for (const f of files) {
    const text = readText(root, f);
    if (text !== undefined) findings.push(...scanText(f, text, retired));
  }
  return result("names", findings, [`${retired.length} patterns, ${files.length} files scanned`]);
}
