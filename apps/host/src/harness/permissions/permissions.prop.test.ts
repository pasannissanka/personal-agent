// Exhaustive over small domains (no fast-check in this package).
import { DataClass, RiskClass } from "@hn/spec-schema";
import { describe, expect, it } from "vitest";
import { childScope, decide, type RunScope } from "./index";

const TOOLS = [
  ...["que", "query", "query_more", "solve", "pack__a__x"],
  ...["mcp__a__read", "mcp__a__write", "mcp__ab__read", "mcp__A__read"],
];
const MCP = TOOLS.filter((t) => t.startsWith("mcp__"));
const UNDER_A = ["mcp__a__read", "mcp__a__write"];
/** The oracle: what each pattern matches among TOOLS, written out by hand. */
const MATCHES: Record<string, string[]> = {
  "*": TOOLS,
  "que*": ["que", "query", "query_more"],
  "query*": ["query", "query_more"],
  query: ["query"],
  solve: ["solve"],
  "mcp__*": MCP,
  "mcp__a*": [...UNDER_A, "mcp__ab__read"],
  "mcp__a__*": UNDER_A,
  mcp__a__read: ["mcp__a__read"],
  "zz*": [],
};
const matched = (patterns: readonly string[], tool: string) =>
  patterns.some((p) => MATCHES[p]?.includes(tool));
const grants = (s: RunScope, tool: string) =>
  matched(s.tools, tool) && !matched(s.disallowedTools, tool);

const LISTS: string[][] = [
  [],
  ...Object.keys(MATCHES).map((p) => [p]),
  ["query", "mcp__a__*"],
  ["que*", "mcp__a__read"],
  ["solve", "mcp__*"],
];
const BANS: string[][] = [[], ["query"], ["que*"], ["mcp__a__*"]];

const base: RunScope = {
  tools: ["*"],
  disallowedTools: [],
  dataClearance: "local_only",
  riskCeiling: "money",
  maxTurns: 12,
  maxBudget: 3,
  spawnDepth: 1,
};
const allowed = (s: RunScope, tool: string) =>
  decide(s, { tool, risk: "read" }, () => []).outcome === "allow";

/** Higher sees or does more. */
const CLEARANCE: Record<DataClass, number> = { shareable: 0, pseudonymizable: 1, local_only: 2 };
const CEILING: Record<RiskClass, number> = {
  read: 0,
  draft: 1,
  reversible: 2,
  irreversible: 3,
  money: 4,
};

describe("child scopes", () => {
  it("C-11 child scope never exceeds parent", () => {
    const wrong: string[] = [];
    for (const pt of LISTS) {
      for (const rt of LISTS) {
        for (const pd of BANS) {
          for (const rd of BANS) {
            const parent = { ...base, tools: pt, disallowedTools: pd };
            const request = { ...base, tools: rt, disallowedTools: rd };
            const child = childScope(parent, request);
            const label = JSON.stringify({ pt, pd, rt, rd });
            for (const tool of TOOLS) {
              const expected = grants(parent, tool) && grants(request, tool);
              if (allowed(child, tool) !== expected) wrong.push(`${tool} ${label}`);
            }
            for (const pattern of child.tools) {
              const covered = MATCHES[pattern]?.every((t) => matched(pt, t) && matched(rt, t));
              if (!covered) wrong.push(`field ${pattern} ${label}`);
            }
          }
        }
      }
    }
    expect(wrong.slice(0, 5)).toEqual([]);
  });

  it("C-11 takes the lower clearance, ceiling, turns, budget and depth", () => {
    const pairs = <T>(values: readonly T[]) => values.flatMap((a) => values.map((b) => [a, b]));
    for (const [a, b] of pairs(DataClass.options) as [DataClass, DataClass][]) {
      const child = childScope({ ...base, dataClearance: a }, { ...base, dataClearance: b });
      expect(CLEARANCE[child.dataClearance]).toBe(Math.min(CLEARANCE[a], CLEARANCE[b]));
    }
    for (const [a, b] of pairs(RiskClass.options) as [RiskClass, RiskClass][]) {
      const child = childScope({ ...base, riskCeiling: a }, { ...base, riskCeiling: b });
      expect(CEILING[child.riskCeiling]).toBe(Math.min(CEILING[a], CEILING[b]));
    }
    for (const [a, b] of pairs([0, 1, 12]) as [number, number][]) {
      const child = childScope({ ...base, maxTurns: a }, { ...base, maxTurns: b });
      expect(child.maxTurns).toBe(Math.min(a, b));
    }
    for (const [a, b] of pairs([0, 0.05, 3]) as [number, number][]) {
      const child = childScope({ ...base, maxBudget: a }, { ...base, maxBudget: b });
      expect(child.maxBudget).toBe(Math.min(a, b));
    }
    for (const parent of [1, 2, 5]) {
      for (const request of [0, 1, 9]) {
        const child = childScope({ ...base, spawnDepth: parent }, { ...base, spawnDepth: request });
        expect(child.spawnDepth).toBeLessThanOrEqual(Math.min(parent - 1, request));
        expect(child.spawnDepth).toBeGreaterThanOrEqual(0);
      }
    }
  });

  it("C-11 a grandchild is within both ancestors", () => {
    // Minted runs stop at depth 1, so only a hand-built root can be narrowed twice.
    const root: RunScope = {
      ...base,
      tools: ["que*", "mcp__*"],
      disallowedTools: ["query_more"],
      riskCeiling: "irreversible",
      spawnDepth: 2,
    };
    const child = childScope(root, {
      ...base,
      tools: ["query*", "mcp__a*", "solve"],
      dataClearance: "pseudonymizable",
      maxTurns: 6,
      spawnDepth: 9,
    });
    const grandchild = childScope(child, {
      ...base,
      disallowedTools: ["mcp__a__read"],
      maxBudget: 1,
      spawnDepth: 9,
    });
    expect(TOOLS.filter((t) => allowed(grandchild, t))).toEqual([
      "query",
      "mcp__a__write",
      "mcp__ab__read",
    ]);
    expect(grandchild).toMatchObject({
      dataClearance: "pseudonymizable",
      riskCeiling: "irreversible",
      maxTurns: 6,
      maxBudget: 1,
      spawnDepth: 0,
    });
    expect(() => childScope(grandchild, base)).toThrow(
      expect.objectContaining({ code: "permission.depth_exceeded" }),
    );
  });
});

const SELECTORS = [
  { tools: ["*"] },
  { tools: ["query"] },
  { tools: ["mcp__*"] },
  { risk: ["read"] },
  { risk: ["irreversible", "money"] },
  { tools: ["que*"], risk: ["draft"] },
];
const RULES: unknown[] = ["allow", "ask", "deny"].flatMap((effect) =>
  SELECTORS.map((s) => ({ effect, ...s })),
);
const BASES: { rules: unknown[] }[][] = [
  [],
  ...RULES.map((r) => [{ rules: [r] }]),
  [{ rules: [RULES[0], RULES[9]] }, { rules: [RULES[15]] }],
];
const SCOPES: RunScope[] = [
  base,
  { ...base, spawnDepth: 0, riskCeiling: "reversible" },
  { ...base, tools: ["que*", "mcp__a__*"], disallowedTools: ["query_more"] },
];
const CALLS = ["query", "solve", "run_subagent", "mcp__a__write", "pack__a__x"].flatMap((tool) =>
  RiskClass.options.map((risk) => ({ tool, risk })),
);
const RANK = { allow: 0, ask: 1, deny: 2 };
const rank = (s: RunScope, call: (typeof CALLS)[number], bodies: unknown[]) =>
  RANK[decide(s, call, () => bodies).outcome];

describe("rules only tighten", () => {
  it("C-12 agent-authored rule never widens", () => {
    const additions: unknown[] = [
      ...RULES.map((r) => ({ rules: [r] })),
      { rules: [{ effect: "allow" }] },
      { rules: [], allowAll: true },
      null,
    ];
    const wrong: string[] = [];
    for (const s of SCOPES) {
      for (const call of CALLS) {
        for (const bodies of BASES) {
          const before = rank(s, call, bodies);
          const [first, ...rest] = bodies;
          for (const [i, added] of additions.entries()) {
            const variants = [
              [...bodies, added],
              [added, ...bodies],
            ];
            const extra = RULES[i];
            if (first && extra) variants.push([{ rules: [extra, ...first.rules] }, ...rest]);
            for (const after of variants) {
              if (rank(s, call, after) < before) wrong.push(JSON.stringify({ call, after }));
            }
          }
        }
      }
    }
    expect(wrong.slice(0, 5)).toEqual([]);
  });

  it("C-12 the outcome does not depend on the order of rules or bodies", () => {
    for (const s of SCOPES) {
      for (const call of CALLS) {
        for (const a of RULES) {
          for (const b of RULES) {
            const one = decide(s, call, () => [{ rules: [a, b] }]);
            expect(decide(s, call, () => [{ rules: [b, a] }])).toEqual(one);
            expect(decide(s, call, () => [{ rules: [b] }, { rules: [a] }])).toEqual(one);
          }
        }
      }
    }
  });
});
