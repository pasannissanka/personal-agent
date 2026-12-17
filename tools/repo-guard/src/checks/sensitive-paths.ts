// `sensitive-paths`: when a changed file matches .github/sensitive-paths.txt, the PR body must
// carry a filled "### Security review" block: every C-ID tagged on the matched globs is named,
// and exactly one verdict (PASS or CONCERNS) is given. BLOCK fails.
import { readFileSync } from "node:fs";
import { section, stripComments } from "../markdown.ts";
import { loadSensitive, SENSITIVE_FILE, type SensitiveEntry, sensitiveMatches } from "../policy.ts";
import {
  type CheckContext,
  type CheckResult,
  type Finding,
  missingInput,
  result,
} from "../types.ts";

export interface ReviewBlock {
  text: string;
  cids: Set<string>;
  verdicts: string[];
}

export function parseReviewBlock(body: string): ReviewBlock | undefined {
  const lines = stripComments(body).split(/\r?\n/);
  const sec = section(lines, /^security review\b/i);
  if (!sec) return undefined;
  const text = lines.slice(sec.start, sec.end).join("\n");
  const cids = new Set([...text.matchAll(/\bC-\d{2}\b/g)].map((m) => m[0]));
  const verdicts = [
    ...new Set([...text.matchAll(/\b(PASS|CONCERNS|BLOCK)\b/g)].map((m) => m[1] as string)),
  ];
  return { text, cids, verdicts };
}

export function evaluate(
  entries: readonly SensitiveEntry[],
  files: readonly string[],
  body: string | undefined,
): { findings: Finding[]; matched: Map<string, SensitiveEntry[]> } {
  const matched = new Map<string, SensitiveEntry[]>();
  for (const f of files) {
    const m = sensitiveMatches(entries, f);
    if (m.length > 0) matched.set(f, m);
  }
  if (matched.size === 0) return { findings: [], matched };
  const required = new Set([...matched.values()].flat().flatMap((e) => e.cids));
  const touched = [...matched.keys()];
  const list =
    touched.slice(0, 5).join(", ") + (touched.length > 5 ? ` (+${touched.length - 5} more)` : "");
  if (body === undefined) {
    return {
      findings: [
        { message: `sensitive paths changed (${list}); pass the PR body with --pr-body <file>` },
      ],
      matched,
    };
  }
  const block = parseReviewBlock(body);
  if (!block?.text.trim()) {
    return {
      findings: [
        {
          message: `sensitive paths changed (${list}); the PR body needs a filled "### Security review" block`,
          cids: [...required],
        },
      ],
      matched,
    };
  }
  const findings: Finding[] = [];
  const missing = [...required].filter((c) => !block.cids.has(c));
  if (missing.length > 0)
    findings.push({
      message: `Security review does not name ${missing.join(", ")}`,
      cids: missing,
    });
  if (required.size === 0 && block.cids.size === 0)
    findings.push({ message: "Security review names no C-IDs" });
  if (block.verdicts.length !== 1) {
    findings.push({
      message: `Security review needs exactly one verdict (PASS or CONCERNS); found ${block.verdicts.join("/") || "none"}`,
    });
  } else if (block.verdicts[0] === "BLOCK") {
    findings.push({ message: "Security review verdict is BLOCK; resolve the findings first" });
  }
  return { findings, matched };
}

export function checkSensitivePaths(ctx: CheckContext): CheckResult {
  const entries = loadSensitive(ctx.root);
  if (!entries) return missingInput("sensitive-paths", ctx, SENSITIVE_FILE);
  const files = ctx.files ?? [];
  const body = ctx.prBody === undefined ? undefined : readFileSync(ctx.prBody, "utf8");
  const { findings, matched } = evaluate(entries, files, body);
  const notes = [
    `${entries.length} globs, ${files.length} changed files, ${matched.size} sensitive`,
  ];
  if (body === undefined && !ctx.strict && matched.size > 0) {
    // Local runs (lefthook, `pnpm guard`) have no PR body: remind, do not fail. CI passes --pr-body-file.
    const cids = [...new Set([...matched.values()].flat().flatMap((e) => e.cids))].sort();
    notes.push(
      `sensitive: ${[...matched.keys()].join(", ")}; the PR needs a "### Security review" block naming ${cids.join(", ") || "the C-IDs"} (CI enforces)`,
    );
    return result("sensitive-paths", [], notes);
  }
  return result("sensitive-paths", findings, notes);
}
