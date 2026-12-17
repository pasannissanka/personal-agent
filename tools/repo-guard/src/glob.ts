// Minimal glob matcher for repo-relative POSIX paths. Zero dependencies.
// Supports: `**` (any number of path segments), `*` and `?` (within a segment),
// `[abc]` / `[!abc]` classes, `{a,b}` braces (nested), a leading `/` (anchored
// to the repo root, which is the default anyway) and a trailing `/` (directory).
// A pattern with no `/` matches the basename at any depth, like .gitignore.

/** Expand `{a,b}` groups (nested allowed) into a flat list of patterns. */
export function expandBraces(pattern: string): string[] {
  const open = findTopLevelBrace(pattern);
  if (open === -1) return [pattern];
  let depth = 0;
  let close = -1;
  const commas: number[] = [];
  for (let i = open; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === "\\") {
      i++;
      continue;
    }
    if (c === "{") depth++;
    else if (c === "}") {
      depth--;
      if (depth === 0) {
        close = i;
        break;
      }
    } else if (c === "," && depth === 1) commas.push(i);
  }
  if (close === -1 || commas.length === 0) {
    // Unbalanced or `{x}` with no comma: treat the brace literally.
    return [pattern];
  }
  const head = pattern.slice(0, open);
  const tail = pattern.slice(close + 1);
  const parts: string[] = [];
  let start = open + 1;
  for (const comma of [...commas, close]) {
    parts.push(pattern.slice(start, comma));
    start = comma + 1;
  }
  const out: string[] = [];
  for (const part of parts) {
    for (const expanded of expandBraces(head + part + tail)) out.push(expanded);
  }
  return out;
}

function findTopLevelBrace(p: string): number {
  for (let i = 0; i < p.length; i++) {
    if (p[i] === "\\") {
      i++;
      continue;
    }
    if (p[i] === "{") return i;
  }
  return -1;
}

const REGEX_SPECIAL = /[.+^$()|\\]/;

/** Normalise a pattern: strip `./` and `/` prefixes, add `**` after a trailing `/`, basename rule. */
export function normalisePattern(pattern: string): string {
  let p = pattern.trim().replace(/\\/g, "/");
  if (p.startsWith("./")) p = p.slice(2);
  const anchored = p.startsWith("/");
  if (anchored) p = p.slice(1);
  if (p.endsWith("/")) p = `${p}**`;
  if (!anchored && !p.includes("/")) p = `**/${p}`;
  return p;
}

/** Compile one brace-free pattern to an anchored RegExp. */
export function globToRegExp(pattern: string): RegExp {
  const p = normalisePattern(pattern);
  let re = "";
  for (let i = 0; i < p.length; i++) {
    const c = p[i] as string;
    if (c === "*") {
      if (p[i + 1] === "*") {
        const atSegmentStart = i === 0 || p[i - 1] === "/";
        const next = p[i + 2];
        if (atSegmentStart && next === "/") {
          re += "(?:.*/)?";
          i += 2;
          continue;
        }
        if (atSegmentStart && next === undefined) {
          re += ".*";
          i += 1;
          continue;
        }
        re += "[^/]*";
        i += 1;
        continue;
      }
      re += "[^/]*";
    } else if (c === "?") {
      re += "[^/]";
    } else if (c === "[") {
      const end = p.indexOf("]", i + 1);
      if (end === -1) {
        re += "\\[";
        continue;
      }
      let body = p.slice(i + 1, end);
      if (body.startsWith("!")) body = `^${body.slice(1)}`;
      re += `[${body.replace(/\\/g, "\\\\")}]`;
      i = end;
    } else if (REGEX_SPECIAL.test(c)) {
      re += `\\${c}`;
    } else {
      re += c;
    }
  }
  return new RegExp(`^${re}$`);
}

const cache = new Map<string, RegExp[]>();

function compiled(pattern: string): RegExp[] {
  let res = cache.get(pattern);
  if (!res) {
    res = expandBraces(pattern).map(globToRegExp);
    cache.set(pattern, res);
  }
  return res;
}

/** True when the repo-relative path matches the glob. */
export function matchGlob(pattern: string, path: string): boolean {
  const p = toPosix(path).replace(/^\.\//, "").replace(/^\//, "");
  return compiled(pattern).some((r) => r.test(p));
}

export function matchAny(patterns: readonly string[], path: string): boolean {
  return patterns.some((g) => matchGlob(g, path));
}

export function toPosix(p: string): string {
  return p.replace(/\\/g, "/");
}
