import { type RiskClass, RiskClass as Risks } from "@hn/spec-schema";
import { parseToolName } from "@hn/validate";
import { describe, expect, it } from "vitest";
import { canMatch, compareRules, decide, isRuleBody, OUTCOMES, type RunScope } from "./index";
import { covers } from "./scope";

const SCOPE: RunScope = {
  tools: ["*"],
  disallowedTools: [],
  dataClearance: "local_only",
  riskCeiling: "money",
  maxTurns: 12,
  maxBudget: 3,
  spawnDepth: 1,
};
const answer = (tool: string, risk: RiskClass, bodies: unknown[]) =>
  decide(SCOPE, { tool, risk }, () => bodies).outcome;
const rule = (effect: string, tools?: string[], risk?: RiskClass[]) => ({
  rules: [{ effect, ...(tools && { tools }), ...(risk && { risk }) }],
});
const long = "a".repeat(64);

describe("the body check of a permission object", () => {
  it.each([
    ["one tool", rule("ask", ["memory"])],
    ["every tool of a server", rule("deny", ["mcp__a__*"])],
    ["a risk class", rule("ask", undefined, ["draft"])],
    ["an allow", rule("allow", ["memory"])],
    ["64 rules", { rules: Array.from({ length: 64 }, () => rule("ask", ["memory"]).rules[0]) }],
  ])("takes %s", (_what, body) => {
    expect(isRuleBody(body)).toBe(true);
  });

  it.each<[string, unknown]>([
    ["nothing", undefined],
    ["null", null],
    ["a list", []],
    ["no rules", {}],
    ["an empty list of rules", { rules: [] }],
    ["another key", { ...rule("ask", ["memory"]), note: "x" }],
    ["another key in a rule", { rules: [{ effect: "ask", tools: ["memory"], when: "x" }] }],
    ["an unknown effect", rule("maybe", ["memory"])],
    ["no selector", rule("deny")],
    ["no tools", rule("deny", [])],
    ["an unknown risk class", rule("deny", undefined, ["huge" as RiskClass])],
    ["a risk class twice", rule("deny", undefined, ["read", "read"])],
    ["a star inside", rule("deny", ["mcp__*__write"])],
    ["a name that no tool can have", rule("deny", ["Memory"])],
    ["a prefix that no tool can have", rule("deny", ["Mem*"])],
    ["65 rules", { rules: Array.from({ length: 65 }, () => rule("ask", ["memory"]).rules[0]) }],
    ["257 tools", rule("ask", new Array(257).fill("memory"))],
  ])("C-12 refuses %s", (_what, body) => {
    expect(isRuleBody(body)).toBe(false);
  });

  it("C-14 a prefix can match exactly when a tool name can start with it", () => {
    // Every start of a valid name can, up to a length that leaves room for one more character.
    const names = ["memory", "run_subagent", "mcp__My-srv__do_It", "pack__a__b_c", "m2", long];
    for (const name of names) {
      expect(parseToolName(name)).not.toBeNull();
      for (let n = 0; n < name.length; n++) {
        expect([name.slice(0, n), canMatch(`${name.slice(0, n)}*`)]).toEqual([
          name.slice(0, n),
          true,
        ]);
      }
    }
    const never = [
      "_",
      "2",
      "M",
      "a__",
      "a__b",
      "a-b",
      "mcp___",
      "mcp__a___",
      "mcp__a__b__",
      "pack__-_-__c__",
    ];
    for (const start of never) expect([start, canMatch(`${start}*`)]).toEqual([start, false]);
    expect(canMatch(`${long}*`)).toBe(false);
    // No room is left for the second part of the name.
    expect(canMatch(`mcp__${"a".repeat(57)}*`)).toBe(false);
  });
});

/** The answer that the entries give for a call: the longest that covers it, and a full name before a prefix. */
function said(changes: ReturnType<typeof compareRules>, tool: string, risk: RiskClass) {
  const all = [
    ...changes.looser.map((c) => ({ ...c, list: "looser" })),
    ...changes.stricter.map((c) => ({ ...c, list: "stricter" })),
  ].filter((c) => c.risk === risk && covers(c.tools, tool));
  const rank = (p: string) => (p.endsWith("*") ? p.length : 1000);
  return all.sort((a, b) => rank(b.tools) - rank(a.tools))[0];
}

describe("what a change of the rules does", () => {
  it("names the tool and every risk class", () => {
    const { looser, stricter } = compareRules([], [rule("ask", ["memory"])]);
    expect(looser).toEqual([]);
    expect(stricter).toEqual(
      ["read", "draft", "reversible"].map((risk) => ({
        tools: "memory",
        risk,
        from: "allow",
        to: "ask",
      })),
    );
  });

  it("says that everything gets looser when a body that denied all goes away", () => {
    const { looser, stricter } = compareRules([{ rules: "?" }], []);
    expect(stricter).toEqual([]);
    expect(looser).toContainEqual({ tools: "*", risk: "read", from: "deny", to: "allow" });
    expect(looser).toContainEqual({ tools: "mcp__*", risk: "reversible", from: "deny", to: "ask" });
  });

  it("C-12 an allow rule changes nothing", () => {
    for (const tools of [["*"], ["memory"], ["mcp__*"]]) {
      expect(compareRules([], [rule("allow", tools)])).toEqual({ looser: [], stricter: [] });
      const deny = rule("deny", ["mem*"]);
      expect(compareRules([deny], [deny, rule("allow", tools)])).toEqual({
        looser: [],
        stricter: [],
      });
    }
  });

  it("C-12 is what decide answers before and after, for every call", () => {
    const TOOLS = ["memory", "memo", "query", "mcp__a__read", "mcp__a__write", "mcp__ab__read"];
    const NAMES = [...TOOLS, "pack__a__x", "solve"];
    const PATTERNS = ["*", "mem*", "memo", "memory", "m*", "mcp__*", "mcp__a*", "mcp__a__*"];
    const SELECTORS = [...PATTERNS.map((p) => [p]), ["mcp__a__read"], ["query", "mcp__a__read"]];
    const RISKS: (RiskClass[] | undefined)[] = [undefined, ["read"], ["reversible", "money"]];
    const some = SELECTORS.flatMap((tools) =>
      OUTCOMES.flatMap((effect) => RISKS.map((risk) => rule(effect, tools, risk))),
    );
    const BASES = [[], [rule("deny", ["mcp__a__*"])], [rule("ask", ["*"]), rule("deny", ["memo"])]];
    const wrong: string[] = [];
    let changed = 0;
    for (const base of BASES) {
      for (const a of [undefined, ...some]) {
        // Every pair would be slow; a stride that shares no factor with the length reaches all of them in turn.
        for (let i = 0; i < 12; i++) {
          const b = some[(i * 7 + some.indexOf(a as never) * 5 + 5) % some.length];
          const before = a ? [...base, a] : base;
          const after = [...base, b];
          const changes = compareRules(before, after);
          for (const tool of NAMES) {
            for (const risk of Risks.options) {
              const [from, to] = [answer(tool, risk, before), answer(tool, risk, after)];
              const entry = said(changes, tool, risk);
              if (from !== to) changed++;
              const isRight = entry ? entry.from === from && entry.to === to : from === to;
              const isLooser = OUTCOMES.indexOf(to as never) < OUTCOMES.indexOf(from as never);
              const isListed = from === to || entry?.list === (isLooser ? "looser" : "stricter");
              if (!isRight || !isListed) {
                wrong.push(JSON.stringify({ tool, risk, before, after, from, to, entry }));
              }
            }
          }
        }
      }
    }
    expect(wrong.slice(0, 3)).toEqual([]);
    expect(changed).toBeGreaterThan(1000);
    // Many calls and no waiting: beside the tests of other packages it has taken more than the usual 5 seconds.
  }, 30_000);
});
