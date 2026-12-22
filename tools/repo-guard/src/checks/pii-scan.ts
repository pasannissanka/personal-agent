// `pii-scan`: no real personal data in prompts, fixtures, evals or cassettes (C-28).
// Finds what has a recognisable shape. Left to review: names, street addresses and message text; local phone
// formats other than the North American one; 12-digit NICs and other countries' IDs; file names, test names,
// commits and anything outside PII_SCOPE. A finding never prints the value, because CI logs are public.
// A file it cannot read fails. The first eval image or pack icon needs an explicit allowlist here.
import { listFiles, readText } from "../fsutil.ts";
import { matchAny } from "../glob.ts";
import { type CheckContext, type CheckResult, type Finding, result } from "../types.ts";

export const PII_SCOPE = ["packs/**", "evals/**", "specs/fixtures/**"] as const;

/** Domains reserved for documentation and testing (RFC 2606, RFC 6761); the same list as tools/spec-lint. */
const RESERVED_DOMAIN =
  /(?:^|\.)(?:example\.(?:com|org|net)|[^.]+\.(?:test|example|invalid|localhost))$/i;
/** 555-0100 to 555-0199, the fictional North American range, with or without country and area code. */
const FICTIONAL_PHONE = /^\+?1?[ .-]*(?:\(?\d{3}\)?[ .-]*)?555[ .-]?01\d{2}(?!\d)/;

interface Rule {
  kind: string;
  re: RegExp;
  use: string;
  allowed?: (m: RegExpMatchArray) => boolean;
}

const PHONE = {
  use: "use the fictional range 555-0100 to 555-0199",
  allowed: (m: RegExpMatchArray): boolean => FICTIONAL_PHONE.test(m[0]),
};

const RULES: readonly Rule[] = [
  {
    kind: "e-mail address on a non-reserved domain",
    // The lookbehind starts each run once; without it a long token with no "@" takes quadratic time.
    re: /(?<![\p{L}\p{N}._%+-])[\p{L}\p{N}._%+-]+@((?:[\p{L}\p{N}-]+\.)+\p{L}{2,})/gu,
    use: "use example.com or a .test domain",
    allowed: (m) => RESERVED_DOMAIN.test(m[1] ?? ""),
  },
  {
    kind: "international phone number",
    re: /(?<![\w+])\+\d(?:[ ().-]{0,2}\d){7,}(?!\w)/g,
    ...PHONE,
  },
  {
    kind: "phone number",
    re: /(?<![\w+.-])(?:\(\d{3}\) ?|\d{3}[ .-])\d{3}[ .-]\d{4}(?![\w-]|\.\d)/g,
    ...PHONE,
  },
  { kind: "US SSN", re: /(?<![\w-])\d{3}-\d{2}-\d{4}(?![\w-])/g, use: "remove it" },
  { kind: "Sri Lankan NIC number", re: /(?<![\w-])\d{9}[VvXx](?![\w-])/g, use: "remove it" },
];

/** JSON escapes such as `\n` put a letter right before a value, which would hide it. */
const JSON_ESCAPE = /\\(?:[bfnrt]|u[0-9a-fA-F]{4})/g;

export function scanPii(file: string, text: string): Finding[] {
  const findings: Finding[] = [];
  text.split(/\r?\n/).forEach((raw, i) => {
    const line = raw.replace(JSON_ESCAPE, " ");
    for (const rule of RULES)
      for (const m of line.matchAll(rule.re)) {
        if (rule.allowed?.(m)) continue;
        findings.push({
          file,
          line: i + 1,
          message: `${rule.kind} (value not shown); ${rule.use}`,
          cids: ["C-28"],
        });
      }
  });
  return findings;
}

export function checkPiiScan(ctx: CheckContext): CheckResult {
  const files = (ctx.files ?? listFiles(ctx.root)).filter((f) => matchAny(PII_SCOPE, f));
  const findings = files.flatMap((file) => {
    const text = readText(ctx.root, file);
    if (text !== undefined) return scanPii(file, text);
    const message = "cannot be scanned (binary or over 2 MiB); split it or keep it elsewhere";
    return [{ file, message, cids: ["C-28"] }];
  });
  return result("pii-scan", findings, [`${files.length} files scanned`]);
}
