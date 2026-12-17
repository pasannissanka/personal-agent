// Tolerant Markdown helpers: headings, sections, tables, front matter, comment and allow blocks.

export interface Heading {
  level: number;
  text: string;
  /** 0-based line index. */
  index: number;
}

export function headings(lines: readonly string[]): Heading[] {
  const out: Heading[] = [];
  let fenced = false;
  lines.forEach((line, index) => {
    if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
    if (fenced) return;
    const m = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
    if (m?.[1] && m[2] !== undefined) out.push({ level: m[1].length, text: m[2], index });
  });
  return out;
}

/** Lines of the section under the first heading matching `re` (heading line excluded). */
export function section(
  lines: readonly string[],
  re: RegExp,
): { heading: Heading; start: number; end: number } | undefined {
  const hs = headings(lines);
  const h = hs.find((x) => re.test(x.text));
  if (!h) return undefined;
  const next = hs.find((x) => x.index > h.index && x.level <= h.level);
  return { heading: h, start: h.index + 1, end: next ? next.index : lines.length };
}

/** Split a Markdown table row on unescaped pipes; unescape `\|`. */
export function splitRow(line: string): string[] {
  let s = line.trim();
  if (s.startsWith("|")) s = s.slice(1);
  if (s.endsWith("|") && !s.endsWith("\\|")) s = s.slice(0, -1);
  const cells: string[] = [];
  let cur = "";
  let inCode = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === "\\" && s[i + 1] === "|") {
      cur += "|";
      i++;
      continue;
    }
    if (c === "`") inCode = !inCode;
    if (c === "|" && !inCode) {
      cells.push(cur.trim());
      cur = "";
      continue;
    }
    cur += c;
  }
  cells.push(cur.trim());
  return cells;
}

export interface Table {
  headers: string[];
  rows: { cells: string[]; line: number }[];
}

/** First table at or after `from` and before `to`. */
export function firstTable(
  lines: readonly string[],
  from = 0,
  to = lines.length,
): Table | undefined {
  for (let i = from; i < to - 1; i++) {
    const line = lines[i] ?? "";
    const sep = lines[i + 1] ?? "";
    if (line.trim().startsWith("|") && /^\s*\|?\s*:?-{2,}/.test(sep)) {
      const headers = splitRow(line);
      const rows: Table["rows"] = [];
      for (let j = i + 2; j < to; j++) {
        const r = lines[j] ?? "";
        if (!r.trim().startsWith("|")) break;
        rows.push({ cells: splitRow(r), line: j + 1 });
      }
      return { headers, rows };
    }
  }
  return undefined;
}

/** Top-level `key: value` scalars from a leading `---` front matter block. */
export function frontMatter(text: string): Record<string, string> {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
  const out: Record<string, string> = {};
  if (!m?.[1]) return out;
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^([A-Za-z_][\w-]*)\s*:\s*(.*)$/.exec(line);
    if (kv?.[1] && kv[2] !== undefined)
      out[kv[1].toLowerCase()] = kv[2].replace(/^["']|["']$/g, "").trim();
  }
  return out;
}

/** Replace HTML comments with blanks, preserving line structure. */
export function stripComments(text: string): string {
  return text.replace(/<!--[\s\S]*?-->/g, (m) => m.replace(/[^\n]/g, ""));
}

const ALLOW_START = /<!--\s*naming-lint:allow\s*-->/;
const ALLOW_END = /<!--\s*naming-lint:end\s*-->/;

/** Blank out lines inside `<!-- naming-lint:allow -->` … `<!-- naming-lint:end -->` (markers included). */
export function stripAllowBlocks(lines: readonly string[]): string[] {
  const out: string[] = [];
  let inside = false;
  for (const line of lines) {
    if (!inside && ALLOW_START.test(line)) {
      inside = !ALLOW_END.test(line);
      out.push("");
      continue;
    }
    if (inside) {
      if (ALLOW_END.test(line)) inside = false;
      out.push("");
      continue;
    }
    out.push(line);
  }
  return out;
}

/** Contents of every `inline code` span in a cell. */
export function codeSpans(cell: string): string[] {
  return [...cell.matchAll(/`([^`]+)`/g)].map((m) => m[1] ?? "").filter(Boolean);
}
