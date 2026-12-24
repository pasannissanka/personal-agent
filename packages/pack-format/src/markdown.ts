import { PackError } from "./errors";

export interface Line {
  text: string;
  /** `code` is a line inside a code fence, or the fence itself. */
  kind: "text" | "code" | "comment" | "marker";
  marker?: { id: string; dataClass: string };
}

const MARKER = /^<!-- *hn:section +id=([a-z][a-z0-9-]*) +dataClass=(\w+) *-->$/;

/** Classifies a comment. HTML also ends one at `<!-->`, `<!--->` and `--!>`, so those are not comments here. */
function commentOf(text: string): Line | undefined {
  const inner = text.slice(4, -3);
  if (text.length < 7 || !text.endsWith("-->") || /^-?>|-->|--!>|<!--/.test(inner))
    return undefined;
  const [, id, dataClass] = MARKER.exec(text) ?? [];
  return id && dataClass
    ? { text, kind: "marker", marker: { id, dataClass } }
    : { text, kind: "comment" };
}

/**
 * Sorts the lines of a Markdown text. People read the source and a model reads the result, so both must agree on what
 * is code and what is a comment, or a data class (C-04) or a rule (C-29) could be lost. What could be read in two ways
 * is refused:
 * - A comment starts at the first column, stands alone on its lines and is outside code.
 * - A fence starts at the first column. Markdown ends every list and quote there, and so every fence inside one. A
 *   fence with one to three spaces is refused, because it may or may not belong to a list.
 * - Raw HTML may not hold a fence, and blocks that only their own end tag ends are refused.
 */
export function readLines(path: string, source: string): Line[] {
  const lines: Line[] = [];
  let fence = "";
  let html = false;
  let comment: string[] | undefined;

  for (const text of source.split("\n")) {
    if (comment || (!fence && text.startsWith("<!--"))) {
      comment ??= [];
      comment.push(text);
      if (!text.includes("-->")) continue;
      const line = commentOf(comment.join("\n").trimEnd());
      if (!line) throw new PackError("pack.invalid_comment", path);
      lines.push(line);
      comment = undefined;
      continue;
    }
    if (text.includes("<!--")) throw new PackError("pack.invalid_comment", path);

    if (fence) {
      const close = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(text)?.[1];
      if (close?.startsWith(fence)) fence = "";
      lines.push({ text, kind: "code" });
      continue;
    }
    if (/^[ \t]*$/.test(text)) html = false;
    else if (/^ {0,3}<[a-z/?!]/i.test(text)) html = true;
    fence = /^ {0,3}(?:(`{3,})[^`]*|(~{3,}).*)$/s.exec(text)?.slice(1).find(Boolean) ?? "";
    const endless = /^ {0,3}<(?:[?!]|(?:pre|script|style|textarea)(?:[\s>]|$))/i.test(text);
    if (endless || (fence && (html || text.startsWith(" "))))
      throw new PackError("pack.invalid_fence", path);
    lines.push({ text, kind: fence ? "code" : "text" });
  }
  if (comment) throw new PackError("pack.invalid_comment", path);
  if (fence) throw new PackError("pack.invalid_fence", path);
  return lines;
}

/** The text without its comments. */
export const textOf = (lines: readonly Line[]): string =>
  lines
    .filter((l) => l.kind === "text" || l.kind === "code")
    .map((l) => l.text)
    .join("\n")
    .trim();
