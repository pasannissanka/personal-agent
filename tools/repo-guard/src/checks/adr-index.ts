// `adr-index`: docs/adr/README.md lists every ADR with its current status; numbers are unique;
// status is one of the allowed values. `--write` regenerates the index between
// `<!-- adr-index:start -->` and `<!-- adr-index:end -->` (or the whole file when markers are absent).
import { readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { exists, isDir, readText } from "../fsutil.ts";
import { firstTable, frontMatter, headings, splitRow } from "../markdown.ts";
import {
  type CheckContext,
  type CheckResult,
  type Finding,
  missingInput,
  result,
} from "../types.ts";

export const ADR_DIR = "docs/adr";
export const ADR_INDEX = "docs/adr/README.md";
export const ADR_STATUSES = [
  "Proposed",
  "Accepted",
  "Rejected",
  "Deprecated",
  "Superseded",
] as const;
const START = "<!-- adr-index:start -->";
const END = "<!-- adr-index:end -->";

export interface Adr {
  file: string;
  number: string;
  title: string;
  status: string;
  date: string;
  /** One-line decision summary from front matter (`decision:` or `summary:`), used for new rows. */
  decision: string;
}

export function parseAdr(file: string, text: string): Adr {
  const number = file.slice(0, 4);
  const fm = frontMatter(text);
  const lines = text.split(/\r?\n/);
  let status = fm.status ?? "";
  if (!status) {
    for (const line of lines) {
      const m =
        /^\s*[-*]?\s*\**\s*status\s*\**\s*:\s*\**\s*([A-Za-z][^|\n]*)/i.exec(line) ??
        /^\|\s*\**status\**\s*\|\s*([^|]+)\|/i.exec(line);
      if (m?.[1]) {
        status = m[1].replace(/\*+/g, "").trim();
        break;
      }
    }
  }
  if (!status) {
    // MADR style: "## Status" heading followed by the value.
    const h = headings(lines).find((x) => /^status$/i.test(x.text));
    if (h)
      status =
        lines
          .slice(h.index + 1)
          .find((l) => l.trim())
          ?.replace(/\*+/g, "")
          .trim() ?? "";
  }
  let date = fm.date ?? "";
  if (!date) date = /\b(\d{4}-\d{2}-\d{2})\b/.exec(text)?.[1] ?? "";
  const h1 = headings(lines).find((h) => h.level === 1)?.text ?? fm.title ?? file;
  const title = (fm.title ?? h1).replace(/^ADR[- ]?\d{4}\s*[:.\u2014-]\s*/i, "").trim();
  const decision = fm.decision ?? fm.summary ?? "";
  return { file, number, title, status: status.replace(/\s+#.*$/, "").trim(), date, decision };
}

/** First word of the status, capitalised ("superseded by ADR-0012" -> "Superseded"). */
export function statusWord(status: string): string {
  const w = (/^[A-Za-z]+/.exec(status)?.[0] ?? "").toLowerCase();
  return w ? w[0]?.toUpperCase() + w.slice(1) : "";
}

export function listAdrs(root: string): Adr[] {
  if (!isDir(root, ADR_DIR)) return [];
  return readdirSync(join(root, ADR_DIR))
    .filter((f) => /^\d{4}-.+\.md$/.test(f))
    .sort()
    .map((f) => parseAdr(f, readText(root, `${ADR_DIR}/${f}`) ?? ""));
}

const isTemplate = (a: Adr): boolean => a.number === "0000";

const cell = (s: string): string => s.replace(/\|/g, "\\|").replace(/\s+/g, " ").trim();

/** Existing rows keyed by ADR number, so hand-written columns (e.g. "Decision") survive regeneration. */
export function existingRows(
  index: string | undefined,
): Map<string, { headers: string[]; cells: string[] }> {
  const out = new Map<string, { headers: string[]; cells: string[] }>();
  if (!index) return out;
  const lines = index.split(/\r?\n/);
  const table = firstTable(lines);
  if (!table) return out;
  for (const row of table.rows) {
    const num = /\b(\d{4})\b/.exec(row.cells.slice(0, 2).join(" "))?.[1];
    if (num) out.set(num, { headers: table.headers, cells: row.cells });
  }
  return out;
}

/** `| ADR | Title | Status | <extra columns kept from the old table> |`; anchors `adr-NNNN` for deep links. */
export function renderTable(adrs: readonly Adr[], previous?: string): string {
  const prev = existingRows(previous);
  const prevHeaders = [...prev.values()][0]?.headers ?? ["ADR", "Title", "Status", "Decision"];
  const extra = prevHeaders.slice(3).filter((h) => !/^date$/i.test(h));
  const headers = ["ADR", "Title", "Status", ...(extra.length > 0 ? extra : ["Decision"])];
  const rows = adrs
    .filter((a) => !isTemplate(a))
    .map((a) => {
      const old = prev.get(a.number);
      const extras = headers.slice(3).map((h, i) => {
        const oldCell = old ? old.cells[old.headers.indexOf(h)] : undefined;
        return cell(oldCell ?? (i === 0 ? a.decision : ""));
      });
      return `| <a id="adr-${a.number}"></a>${a.number} | [${cell(a.title)}](${a.file}) | ${cell(a.status)} | ${extras.join(" | ")} |`;
    });
  return [`| ${headers.join(" | ")} |`, `|${headers.map(() => "---").join("|")}|`, ...rows].join(
    "\n",
  );
}

export function renderIndex(existing: string | undefined, adrs: readonly Adr[]): string {
  const table = renderTable(adrs, existing);
  if (existing?.includes(START) && existing.includes(END)) {
    const a = existing.indexOf(START);
    const b = existing.indexOf(END) + END.length;
    return `${existing.slice(0, a)}${START}\n${table}\n${END}${existing.slice(b)}`;
  }
  if (existing) {
    // Replace the first table in place; keep the hand-written preamble and anything after it.
    const lines = existing.split(/\r?\n/);
    const start = lines.findIndex(
      (l, i) => l.trim().startsWith("|") && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1] ?? ""),
    );
    if (start !== -1) {
      let end = start;
      while (end < lines.length && (lines[end] ?? "").trim().startsWith("|")) end++;
      return [...lines.slice(0, start), table, ...lines.slice(end)].join("\n");
    }
  }
  return [
    "<!-- generated by repo-guard adr-index; do not edit the table by hand -->",
    "",
    "# Architecture Decision Records",
    "",
    "Regenerate with `node tools/repo-guard/src/main.ts adr-index --write`.",
    "Template: [0000-template.md](0000-template.md). Process: [docs/guides/write-an-adr.md](../guides/write-an-adr.md).",
    "",
    START,
    table,
    END,
    "",
  ].join("\n");
}

export function checkAdrList(adrs: readonly Adr[], index: string | undefined): Finding[] {
  const f: Finding[] = [];
  const byNum = new Map<string, string>();
  for (const a of adrs) {
    const prev = byNum.get(a.number);
    if (prev)
      f.push({
        file: `${ADR_DIR}/${a.file}`,
        message: `duplicate ADR number ${a.number} (also ${prev})`,
      });
    byNum.set(a.number, a.file);
    if (isTemplate(a)) continue;
    if (!(ADR_STATUSES as readonly string[]).includes(statusWord(a.status))) {
      f.push({
        file: `${ADR_DIR}/${a.file}`,
        message: `status "${a.status}" is not one of ${ADR_STATUSES.join(", ")}`,
      });
    }
  }
  if (index === undefined) {
    f.push({
      file: ADR_INDEX,
      message: "missing; run `node tools/repo-guard/src/main.ts adr-index --write`",
    });
    return f;
  }
  const fix = "run `node tools/repo-guard/src/main.ts adr-index --write`";
  const lines = index.split(/\r?\n/);
  const norm = (s: string): string => s.replace(/\s+/g, " ").trim().toLowerCase();
  for (const a of adrs) {
    if (isTemplate(a)) continue;
    const line = lines.find((l) => l.includes(`(${a.file})`) || l.includes(`(./${a.file})`));
    if (!line) {
      f.push({ file: ADR_INDEX, message: `does not list ${a.file}; ${fix}` });
      continue;
    }
    const cells = splitRow(line).map(norm);
    if (!cells.some((c) => c === norm(a.status) || c === statusWord(a.status).toLowerCase())) {
      f.push({
        file: ADR_INDEX,
        message: `${a.file} is listed without its status "${a.status}"; ${fix}`,
      });
    }
    if (a.title && !norm(line).includes(`[${norm(a.title)}]`)) {
      f.push({
        file: ADR_INDEX,
        message: `${a.file} is listed with a stale title (expected "${a.title}"); ${fix}`,
      });
    }
  }
  const known = new Set(adrs.map((a) => a.file));
  for (const m of index.matchAll(/\(\.?\/?(\d{4}-[^)\s]+\.md)\)/g)) {
    if (!known.has(m[1] as string))
      f.push({ file: ADR_INDEX, message: `links ${m[1]}, which does not exist` });
  }
  return f;
}

export function checkAdrIndex(ctx: CheckContext): CheckResult {
  const adrs = listAdrs(ctx.root);
  if (adrs.length === 0) return missingInput("adr-index", ctx, `${ADR_DIR}/NNNN-*.md`);
  const existing = exists(ctx.root, ADR_INDEX) ? readText(ctx.root, ADR_INDEX) : undefined;
  if (ctx.write) {
    writeFileSync(join(ctx.root, ADR_INDEX), renderIndex(existing, adrs));
    const after = readText(ctx.root, ADR_INDEX);
    return result("adr-index", checkAdrList(adrs, after), [`wrote ${ADR_INDEX}`]);
  }
  if (existing === undefined) return missingInput("adr-index", ctx, ADR_INDEX);
  return result("adr-index", checkAdrList(adrs, existing), [`${adrs.length} ADR files`]);
}
