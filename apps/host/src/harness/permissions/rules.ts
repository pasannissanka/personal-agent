/** Permission rules: how they are read, what they answer, and what changes when they change (C-12, ADR-0050). */
import { RiskClass } from "@hn/spec-schema";
import { parseToolName } from "@hn/validate";
import { covers, isPattern } from "./scope";

/** From loosest to strictest. */
export const OUTCOMES = ["allow", "ask", "deny"] as const;
export type Outcome = (typeof OUTCOMES)[number];

/** Applies when every selector that it has matches. */
export interface Rule {
  effect: Outcome;
  /** Full tool names, or prefixes that end in `*`. */
  tools?: string[];
  risk?: RiskClass[];
}

const DEFAULTS: Record<RiskClass, Outcome> = {
  read: "allow",
  draft: "allow",
  reversible: "allow",
  irreversible: "ask",
  money: "deny",
};
const MCP = "mcp__";

const isListOf = (value: unknown, isItem: (item: unknown) => boolean): value is unknown[] =>
  Array.isArray(value) && value.length > 0 && value.every(isItem);

function object(value: unknown, keys: readonly string[]): Record<string, unknown> {
  const known =
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    Object.keys(value).every((key) => keys.includes(key));
  // Skipping a part that this build does not know could drop a `deny`.
  if (!known) throw new Error("unknown rule shape");
  return value as Record<string, unknown>;
}

function readRule(value: unknown): Rule {
  const rule = object(value, ["effect", "tools", "risk"]);
  const { effect, tools, risk } = rule;
  const valid =
    OUTCOMES.includes(effect as Outcome) &&
    (tools !== undefined || risk !== undefined) &&
    (tools === undefined || isListOf(tools, isPattern)) &&
    (risk === undefined || isListOf(risk, (r) => RiskClass.options.includes(r as RiskClass)));
  if (!valid) throw new Error("malformed rule");
  return rule as unknown as Rule;
}

/** The rules of these bodies of `permission` objects. Throws when one is malformed, whatever it would match. */
export function readRules(bodies: unknown): Rule[] {
  if (!Array.isArray(bodies)) throw new Error("no rules");
  return bodies.flatMap((body) => {
    const { rules } = object(body, ["rules"]);
    if (!Array.isArray(rules)) throw new Error("malformed rules");
    return rules.map(readRule);
  });
}

/**
 * The strictest of the default and every matching rule, so no rule can loosen a default or another rule (C-12). For a
 * pattern it is the answer for the tools that no longer pattern of a rule covers.
 */
export function answerOf(rules: readonly Rule[], tool: string, risk: RiskClass): Outcome {
  // An MCP server writes to someone else's system, where the host has no undo.
  const isExternal = tool.startsWith(MCP) && risk === "reversible";
  const effects: Outcome[] = [isExternal ? "ask" : DEFAULTS[risk]];
  for (const { effect, tools, risk: risks } of rules) {
    const matches =
      (tools?.some((p) => covers(p, tool)) ?? true) && (risks?.includes(risk) ?? true);
    if (matches) effects.push(effect);
  }
  return OUTCOMES.findLast((o) => effects.includes(o)) ?? "deny";
}

/** What can follow a prefix. One of these completes every prefix that a tool name can have (C-14). */
const ENDS = ["a", "_a", "__a", "a__a"];

/** Whether some tool name matches the pattern. The tool does not have to exist. */
export const canMatch = (pattern: string): boolean =>
  isPattern(pattern) &&
  (!pattern.endsWith("*") ||
    ENDS.some((end) => parseToolName(pattern.slice(0, -1) + end) !== null));

/** Of one body. Every tool call goes through all patterns, and `compareRules` through all pairs of them. */
const MAX_RULES = 64;
const MAX_PATTERNS = 256;

/** Whether a body may come into force: it has rules, not too many, and each can match something. */
export function isRuleBody(body: unknown): boolean {
  try {
    const rules = readRules([body]);
    const patterns = rules.flatMap(({ tools }) => tools ?? []);
    const fits = rules.length <= MAX_RULES && patterns.length <= MAX_PATTERNS;
    // Without repeats, so that a body cannot be too large for the event log.
    const isShort = rules.every(({ risk = [] }) => new Set(risk).size === risk.length);
    return rules.length > 0 && fits && isShort && patterns.every(canMatch);
  } catch {
    return false;
  }
}

/** Calls that get another answer. The longest entry that covers a tool counts. */
export interface RuleChange {
  tools: string;
  risk: RiskClass;
  from: Outcome;
  to: Outcome;
}

/** What `decide` would answer with these bodies: it denies everything when it cannot read one. */
function reader(bodies: readonly unknown[]) {
  try {
    const rules = readRules(bodies);
    return { rules, answer: (tool: string, risk: RiskClass) => answerOf(rules, tool, risk) };
  } catch {
    return { rules: [], answer: (): Outcome => "deny" };
  }
}

const lengthOf = (pattern: string) =>
  pattern.endsWith("*") ? pattern.length - 1 : pattern.length + 0.5;

/**
 * Which calls get a looser and which a stricter answer when the rules change, whatever tools there are. The patterns
 * that cover a tool are all prefixes of one another, so the longest one says which rules match. An entry whose answer
 * stays the same is there only where a shorter entry would say otherwise, and stands in the list of that one. A step of
 * a pack tool is a call of its own here.
 */
export function compareRules(before: readonly unknown[], after: readonly unknown[]) {
  const [old, next] = [reader(before), reader(after)];
  const used = [...old.rules, ...next.rules].flatMap(({ tools }) => tools ?? []);
  // The defaults differ for MCP tools.
  const patterns = [...new Set(["*", `${MCP}*`, ...used])].sort(
    (a, b) => lengthOf(a) - lengthOf(b),
  );
  const looser: RuleChange[] = [];
  const stricter: RuleChange[] = [];
  for (const risk of RiskClass.options) {
    const shown: { change: RuleChange; list: RuleChange[] }[] = [];
    for (const tools of patterns) {
      const [from, to] = [old.answer(tools, risk), next.answer(tools, risk)];
      const above = shown.findLast(({ change }) => covers(change.tools, tools));
      const isSame = from === to;
      const isSaid = above ? above.change.from === from && above.change.to === to : isSame;
      if (isSaid) continue;
      const isLooser = OUTCOMES.indexOf(to) < OUTCOMES.indexOf(from);
      const list = isSame && above ? above.list : isLooser ? looser : stricter;
      const change = { tools, risk, from, to };
      list.push(change);
      shown.push({ change, list });
    }
  }
  return { looser, stricter };
}
