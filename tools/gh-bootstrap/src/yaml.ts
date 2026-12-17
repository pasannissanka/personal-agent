// Tiny YAML subset parser for labels.yml, phases.yml and workstream front matter.
// Supports: block maps, block lists (incl. "- key: v" maps), flow lists/maps ([a, b], {a: 1}),
// quoted and plain scalars, "|" and ">" block scalars, comments. No anchors, tags, multi-docs, or complex keys.

export type Yaml = string | number | boolean | null | Yaml[] | { [key: string]: Yaml };

interface Line {
  indent: number;
  text: string; // trimmed, comment stripped
  raw: string;
}

export function stripComment(s: string): string {
  let q = "";
  for (let k = 0; k < s.length; k++) {
    const c = s[k];
    if (q) {
      if (c === "\\" && q === '"') k++;
      else if (c === q) q = "";
    } else if (c === '"' || c === "'") q = c;
    else if (c === "#" && (k === 0 || /\s/.test(s[k - 1] ?? ""))) return s.slice(0, k).trimEnd();
  }
  return s;
}

function unquote(s: string): string {
  if (s.startsWith('"') && s.endsWith('"') && s.length >= 2) {
    return s
      .slice(1, -1)
      .replace(/\\(["\\/nrt])/g, (_m, c: string) => ({ n: "\n", r: "\r", t: "\t" })[c] ?? c);
  }
  if (s.startsWith("'") && s.endsWith("'") && s.length >= 2)
    return s.slice(1, -1).replaceAll("''", "'");
  return s;
}

export function scalar(s: string): string | number | boolean | null {
  const t = s.trim();
  if (t === "" || t === "~" || t === "null") return null;
  if (t === "true") return true;
  if (t === "false") return false;
  if (/^-?\d+(\.\d+)?$/.test(t)) return Number(t);
  return unquote(t);
}

function splitTop(s: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let q = "";
  let cur = "";
  for (let k = 0; k < s.length; k++) {
    const c = s[k] as string;
    if (q) {
      cur += c;
      if (c === "\\" && q === '"') cur += s[++k] ?? "";
      else if (c === q) q = "";
    } else if (c === '"' || c === "'") {
      q = c;
      cur += c;
    } else if (c === "[" || c === "{") {
      depth++;
      cur += c;
    } else if (c === "]" || c === "}") {
      depth--;
      cur += c;
    } else if (c === "," && depth === 0) {
      out.push(cur);
      cur = "";
    } else cur += c;
  }
  if (cur.trim() !== "") out.push(cur);
  return out;
}

/** Index of the key/value colon (followed by space or end), outside quotes and brackets. */
function colonIndex(s: string): number {
  let q = "";
  let depth = 0;
  for (let k = 0; k < s.length; k++) {
    const c = s[k] as string;
    if (q) {
      if (c === "\\" && q === '"') k++;
      else if (c === q) q = "";
    } else if (c === '"' || c === "'") q = c;
    else if (c === "[" || c === "{") depth++;
    else if (c === "]" || c === "}") depth--;
    else if (c === ":" && depth === 0 && (k === s.length - 1 || s[k + 1] === " ")) return k;
  }
  return -1;
}

function inline(s: string): Yaml {
  const t = s.trim();
  if (t.startsWith("[") && t.endsWith("]")) return splitTop(t.slice(1, -1)).map((x) => inline(x));
  if (t.startsWith("{") && t.endsWith("}")) {
    const obj: { [k: string]: Yaml } = {};
    for (const part of splitTop(t.slice(1, -1))) {
      const ci = colonIndex(part.trim());
      if (ci < 0) throw new Error(`yaml: bad flow map entry: ${part}`);
      const p = part.trim();
      obj[String(scalar(p.slice(0, ci)))] = inline(p.slice(ci + 1));
    }
    return obj;
  }
  return scalar(t);
}

export function parseYaml(src: string): Yaml {
  const rawLines = src.replace(/\r\n?/g, "\n").split("\n");
  const lines: Line[] = rawLines.map((r) => ({
    indent: r.length - r.trimStart().length,
    text: stripComment(r.trim()),
    raw: r,
  }));
  let i = 0;

  const skipBlank = () => {
    while (i < lines.length && (lines[i] as Line).text === "") i++;
  };

  function blockScalar(style: string, parentIndent: number): string {
    const body: string[] = [];
    while (i < lines.length) {
      const l = lines[i] as Line;
      if (l.raw.trim() !== "" && l.indent <= parentIndent) break;
      body.push(l.raw);
      i++;
    }
    while (body.length && (body[body.length - 1] as string).trim() === "") body.pop();
    const indents = body.filter((b) => b.trim() !== "").map((b) => b.length - b.trimStart().length);
    const min = indents.length ? Math.min(...indents) : 0;
    const ded = body.map((b) => b.slice(Math.min(min, b.length)));
    const text = style.startsWith(">")
      ? ded.reduce(
          (acc, cur, idx) =>
            idx === 0
              ? cur
              : cur === "" || (ded[idx - 1] ?? "") === ""
                ? `${acc}\n${cur}`
                : `${acc} ${cur}`,
          "",
        )
      : ded.join("\n");
    return style.includes("-") ? text : `${text}\n`;
  }

  function node(): Yaml {
    skipBlank();
    const l = lines[i];
    if (!l) return null;
    return l.text === "-" || l.text.startsWith("- ") ? list(l.indent) : map(l.indent);
  }

  function valueAfterKey(rest: string, indent: number): Yaml {
    if (rest === "") {
      let j = i;
      while (j < lines.length && (lines[j] as Line).text === "") j++;
      const nx = lines[j];
      if (!nx) return null;
      if (nx.indent > indent) {
        i = j;
        return node();
      }
      if (nx.indent === indent && (nx.text === "-" || nx.text.startsWith("- "))) {
        i = j;
        return list(indent);
      }
      return null;
    }
    if (/^[|>][+-]?$/.test(rest)) return blockScalar(rest, indent);
    return inline(rest);
  }

  function map(indent: number): Yaml {
    const obj: { [k: string]: Yaml } = {};
    for (;;) {
      skipBlank();
      const l = lines[i];
      if (!l || l.indent < indent) break;
      if (l.indent > indent) throw new Error(`yaml: unexpected indent at line ${i + 1}`);
      if (l.text === "-" || l.text.startsWith("- ")) break;
      const ci = colonIndex(l.text);
      if (ci < 0) throw new Error(`yaml: expected "key: value" at line ${i + 1}: ${l.text}`);
      const key = String(scalar(l.text.slice(0, ci)));
      const rest = l.text.slice(ci + 1).trim();
      i++;
      obj[key] = valueAfterKey(rest, indent);
    }
    return obj;
  }

  function list(indent: number): Yaml {
    const items: Yaml[] = [];
    for (;;) {
      skipBlank();
      const l = lines[i];
      if (!l || l.indent !== indent || !(l.text === "-" || l.text.startsWith("- "))) break;
      const rest = l.text.slice(1).trim();
      if (rest === "") {
        i++;
        items.push(node());
        continue;
      }
      const isFlowOrQuoted = /^[[{"']/.test(rest);
      if (!isFlowOrQuoted && colonIndex(rest) >= 0) {
        const childIndent = l.raw.indexOf(rest, l.indent + 1);
        lines[i] = { indent: childIndent, text: rest, raw: " ".repeat(childIndent) + rest };
        items.push(map(childIndent));
      } else {
        i++;
        items.push(inline(rest));
      }
    }
    return items;
  }

  const result = node();
  skipBlank();
  if (i < lines.length)
    throw new Error(`yaml: unparsed content at line ${i + 1}: ${(lines[i] as Line).text}`);
  return result;
}

/** Split "---\n<yaml>\n---\n<body>" into parsed front matter and body. */
export function parseFrontMatter(src: string): { data: { [k: string]: Yaml }; body: string } {
  const s = src.replace(/\r\n?/g, "\n");
  if (!s.startsWith("---\n")) return { data: {}, body: s };
  const end = s.indexOf("\n---", 4);
  if (end < 0) return { data: {}, body: s };
  const data = parseYaml(s.slice(4, end));
  const after = s.indexOf("\n", end + 4);
  return {
    data: data && typeof data === "object" && !Array.isArray(data) ? data : {},
    body: after < 0 ? "" : s.slice(after + 1),
  };
}
