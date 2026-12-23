import { DataClass, RiskClass } from "@hn/spec-schema";
import { describe, expect, it } from "vitest";
import {
  childScope,
  type Decision,
  decide,
  MAX_SPAWN_DEPTH,
  mintScope,
  PermissionError,
  type RunScope,
} from "./index";

const CANARY = "zzcanary qqqqqqqq";
const ALLOW: Decision = { outcome: "allow" };
const ASK: Decision = { outcome: "ask" };
const deny = (code: "scope_denied" | "depth_exceeded" | "rule_denied"): Decision => ({
  outcome: "deny",
  code,
});
const OUT_OF_SCOPE = deny("scope_denied");
const BY_RULE = deny("rule_denied");

const scope = (over: Partial<RunScope> = {}): RunScope => ({
  tools: ["*"],
  disallowedTools: [],
  dataClearance: "local_only",
  riskCeiling: "money",
  maxTurns: 12,
  maxBudget: 0.05,
  spawnDepth: 1,
  ...over,
});
const run = (tool: string, risk: RiskClass, bodies: unknown[] = [], s: RunScope = scope()) =>
  decide(s, { tool, risk }, () => bodies);
const body = (...rules: unknown[]) => ({ rules });
const rule = (effect: string, selectors: object = { tools: ["*"] }) => ({ effect, ...selectors });

/** The error must be ours and carry the code; a bare TypeError does not count. */
function thrown(fn: () => unknown, code: PermissionError["code"]): PermissionError {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(PermissionError);
    expect((error as PermissionError).code).toBe(code);
    return error as PermissionError;
  }
  return expect.fail(`expected ${code}`);
}
/** Both entry points that validate a scope. */
function refused(over: object): void {
  const bad = scope(over as Partial<RunScope>);
  thrown(() => mintScope(bad), "permission.invalid_scope");
  thrown(() => childScope(scope(), bad), "permission.invalid_scope");
  thrown(() => childScope(bad, scope()), "permission.invalid_scope");
}

describe("decide: defaults", () => {
  it.each([
    ["query", [ALLOW, ALLOW, ALLOW, ASK, BY_RULE]],
    ["pack__a__x", [ALLOW, ALLOW, ALLOW, ASK, BY_RULE]],
    ["mcp__a__write", [ALLOW, ALLOW, ASK, ASK, BY_RULE]],
  ])("%s by risk class", (tool, expected) => {
    expect(RiskClass.options.map((risk) => run(tool, risk))).toEqual(expected);
  });

  it("C-13 a money call is denied whatever the rules and ceiling say", () => {
    const allowAll = [body(rule("allow"), rule("allow", { risk: ["money"] }))];
    for (const riskCeiling of RiskClass.options) {
      for (const tool of ["query", "mcp__a__pay", "pack__a__x"]) {
        const expected = riskCeiling === "money" ? BY_RULE : OUT_OF_SCOPE;
        expect(run(tool, "money", allowAll, scope({ riskCeiling }))).toEqual(expected);
      }
    }
  });

  it("C-13 an irreversible call is never allowed without asking", () => {
    const allowAll = [body(rule("allow"), rule("allow", { risk: ["irreversible"] }))];
    for (const tool of ["query", "mcp__a__send", "pack__a__x"]) {
      expect(run(tool, "irreversible", allowAll)).toEqual(ASK);
    }
  });
});

describe("decide: scope", () => {
  it.each(["", "mcp__x", "a b", "Query", "a".repeat(65), "query*", "*"])(
    "denies the invalid tool name %j even under `*`",
    (tool) => expect(run(tool, "read")).toEqual(OUT_OF_SCOPE),
  );

  it.each<[string, string[], string[], Decision]>([
    ["query", [], [], OUT_OF_SCOPE],
    ["query", ["query"], [], ALLOW],
    ["query_more", ["query"], [], OUT_OF_SCOPE],
    ["query", ["query*"], [], ALLOW],
    ["que", ["query*"], [], OUT_OF_SCOPE],
    ["mcp__A__read", ["mcp__a__*"], [], OUT_OF_SCOPE],
    ["a".repeat(64), [`${"a".repeat(63)}*`], [], ALLOW],
    ["query", ["*"], ["query"], OUT_OF_SCOPE],
    ["query", ["query"], ["que*"], OUT_OF_SCOPE],
    ["query", ["*"], ["*"], OUT_OF_SCOPE],
  ])("%s with tools %j, disallowed %j", (tool, tools, disallowedTools, expected) => {
    expect(run(tool, "read", [], scope({ tools, disallowedTools }))).toEqual(expected);
  });

  it("orders the risk ceiling read < draft < reversible < irreversible < money", () => {
    const order: RiskClass[] = ["read", "draft", "reversible", "irreversible"];
    for (const [c, riskCeiling] of order.entries()) {
      for (const [r, risk] of order.entries()) {
        const result = run("query", risk, [], scope({ riskCeiling }));
        expect(result).toEqual(r > c ? OUT_OF_SCOPE : r === 3 ? ASK : ALLOW);
      }
    }
  });

  it("denies run_subagent at spawn depth 0 only", () => {
    const at = (spawnDepth: number) => run("run_subagent", "read", [], scope({ spawnDepth }));
    expect(at(0)).toEqual(deny("depth_exceeded"));
    expect(at(1)).toEqual(ALLOW);
  });
});

describe("decide: rules", () => {
  it.each<[string, unknown[], Decision]>([
    ["an empty rule list changes nothing", [body()], ALLOW],
    ["ask tightens allow", [body(rule("ask"))], ASK],
    ["deny gives rule_denied", [body(rule("deny"))], BY_RULE],
    ["the strictest rule wins", [body(rule("deny"), rule("ask"), rule("allow"))], BY_RULE],
    ["the strictest body wins", [body(rule("ask")), body(rule("allow"))], ASK],
    ["another tool does not match", [body(rule("deny", { tools: ["solve"] }))], ALLOW],
    ["any listed pattern matches", [body(rule("deny", { tools: ["solve", "que*"] }))], BY_RULE],
    ["another risk does not match", [body(rule("deny", { risk: ["draft"] }))], ALLOW],
    ["any listed risk matches", [body(rule("deny", { risk: ["draft", "read"] }))], BY_RULE],
    [
      "every selector must match (risk differs)",
      [body(rule("deny", { tools: ["query"], risk: ["draft"] }))],
      ALLOW,
    ],
    [
      "every selector must match (tool differs)",
      [body(rule("deny", { tools: ["solve"], risk: ["read"] }))],
      ALLOW,
    ],
  ])("%s", (_name, bodies, expected) => {
    expect(run("query", "read", bodies)).toEqual(expected);
  });

  it.each<[string, unknown]>([
    ["null body", null],
    ["array body", []],
    ["number body", 1],
    ["string body", "rules"],
    ["no rules key", {}],
    ["null rules", { rules: null }],
    ["object rules", { rules: {} }],
    ["unknown body key", { rules: [], mode: "off" }],
    ["null rule", body(null)],
    ["array rule", body([])],
    ["no selector", body({ effect: "allow" })],
    ["no effect", body({ tools: ["*"] })],
    ["unknown effect", body(rule("block", { tools: ["solve"] }))],
    ["empty tools", body(rule("deny", { tools: [] }))],
    ["empty risk", body(rule("deny", { risk: [] }))],
    ["string tools", body(rule("deny", { tools: "solve" }))],
    ["string risk", body(rule("deny", { risk: "read" }))],
    ["unknown risk", body(rule("deny", { risk: ["read", "huge"] }))],
    ["bad pattern", body(rule("deny", { tools: ["solve", "a*b"] }))],
    ["unknown selector", body(rule("deny", { tools: ["solve"], when: "false" }))],
    ["__proto__ in body", JSON.parse('{"rules":[],"__proto__":{}}')],
    ["constructor in body", JSON.parse('{"rules":[],"constructor":{}}')],
    ["__proto__ in rule", JSON.parse('{"rules":[{"effect":"ask","tools":["*"],"__proto__":{}}]}')],
    [
      "constructor in rule",
      JSON.parse('{"rules":[{"effect":"ask","risk":["read"],"constructor":1}]}'),
    ],
    ["selectors only on __proto__", JSON.parse('{"rules":[{"__proto__":{"effect":"allow"}}]}')],
  ])("fails closed on %s, also next to a good body", (_name, broken) => {
    expect(run("query", "read", [broken])).toEqual(BY_RULE);
    expect(run("query", "read", [body(rule("allow")), broken])).toEqual(BY_RULE);
  });

  it("fails closed when the rule source throws or returns a non-array", () => {
    const sources: (() => unknown)[] = [
      () => {
        throw new Error("store gone");
      },
      () => null,
      () => undefined,
      () => body(),
      () => "[]",
    ];
    for (const source of sources) {
      const call = { tool: "query", risk: "read" as const };
      expect(decide(scope(), call, source as () => unknown[])).toEqual(BY_RULE);
    }
  });

  it("C-12 denies a String object, which would match no exact name", () => {
    const call = { tool: Object("query") as string, risk: "read" as const };
    expect(decide(scope(), call, () => [])).toEqual(OUT_OF_SCOPE);
  });

  it("never throws on a malformed scope or call, and denies", () => {
    const scopes: unknown[] = [null, undefined, [], {}, "scope"];
    for (const over of [
      { tools: "query" },
      { tools: ["a*b"] },
      { disallowedTools: null },
      { disallowedTools: ["**"] },
      { dataClearance: "secret" },
      { riskCeiling: "huge" },
      { maxTurns: -1 },
      { maxBudget: Number.NaN },
      { spawnDepth: Number.NaN },
    ]) {
      scopes.push({ ...scope(), ...over });
    }
    for (const bad of scopes) {
      const call = { tool: "query", risk: "read" as const };
      expect(decide(bad as RunScope, call, () => [])).toEqual(OUT_OF_SCOPE);
    }
    const calls: unknown[] = [null, {}, { tool: 7, risk: "read" }, { tool: "query", risk: "huge" }];
    for (const call of calls) {
      const allowAll = () => [body(rule("allow"))];
      const bad = call as Parameters<typeof decide>[1];
      expect(decide(scope(), bad, () => []).outcome).toBe("deny");
      expect(decide(scope(), bad, allowAll).outcome).toBe("deny");
    }
  });
});

describe("scopes", () => {
  it("accepts every pattern shape and an empty tool list", () => {
    const long = "a".repeat(63);
    const tools = ["*", "que*", "Q*", "_*", "-*", `${long}*`, `${long}a`, "mcp__a__*", "query"];
    for (const list of [tools, []]) {
      expect(mintScope(scope({ tools: list })).tools).toEqual(list);
    }
    expect(run("query", "read", [], mintScope(scope({ tools: [] })))).toEqual(OUT_OF_SCOPE);
  });

  it.each([
    ...["a*b", "**", "*a", "", "a".repeat(65), `${"a".repeat(64)}*`, "mcp__x", "Query"],
    ...["a b*", "mcp.*", 7, null],
  ])("refuses the pattern %j", (pattern) => {
    refused({ tools: [pattern] });
    refused({ disallowedTools: [pattern] });
  });

  it.each<[string, unknown[]]>([
    ["tools", ["*", null]],
    ["disallowedTools", [undefined, {}]],
    ["dataClearance", ["secret", null]],
    ["riskCeiling", ["huge", undefined]],
    ["maxTurns", [Number.NaN, Number.POSITIVE_INFINITY, -1, 1.5, "3"]],
    ["spawnDepth", [Number.NaN, Number.POSITIVE_INFINITY, -1, 0.5, "1"]],
    ["maxBudget", [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -0.01, "1"]],
  ])("refuses a malformed %s", (field, values) => {
    for (const value of values) refused({ [field]: value });
  });

  it("caps a minted run at MAX_SPAWN_DEPTH and keeps the rest", () => {
    expect(MAX_SPAWN_DEPTH).toBe(1);
    expect(mintScope(scope({ spawnDepth: 9 }))).toEqual(scope({ spawnDepth: 1 }));
    for (const dataClearance of DataClass.options) {
      const request = scope({ dataClearance, spawnDepth: 0 });
      expect(mintScope(request)).toEqual(request);
    }
  });

  it("does not let a depth-0 run have a child", () => {
    const parent = mintScope(scope({ spawnDepth: 0 }));
    thrown(() => childScope(parent, scope()), "permission.depth_exceeded");
    const child = childScope(mintScope(scope()), scope());
    expect(child.spawnDepth).toBe(0);
    thrown(() => childScope(child, scope()), "permission.depth_exceeded");
  });

  it("does not mutate its inputs", () => {
    const frozen = (over: Partial<RunScope>) =>
      Object.freeze(
        scope({ ...over, tools: Object.freeze(["que*", "mcp__*"]), spawnDepth: 3 }),
      ) as RunScope;
    const parent = frozen({ disallowedTools: Object.freeze(["solve"]) });
    const request = frozen({ disallowedTools: Object.freeze(["search"]), maxTurns: 3 });
    const before = structuredClone([parent, request]);
    mintScope(parent);
    childScope(parent, request);
    const rules = Object.freeze([Object.freeze(rule("ask", { risk: Object.freeze(["read"]) }))]);
    const bodies = Object.freeze([Object.freeze({ rules })]);
    expect(decide(parent, Object.freeze({ tool: "query", risk: "read" }), () => bodies)).toEqual(
      ASK,
    );
    expect([parent, request]).toEqual(before);
  });

  it("C-10 changing the request later does not widen the run", () => {
    const tools = ["query"];
    const disallowedTools = ["solve"];
    const minted = mintScope(scope({ tools, disallowedTools }));
    tools.push("*");
    disallowedTools.pop();
    expect(minted).toEqual(scope({ tools: ["query"], disallowedTools: ["solve"] }));
    for (const s of [minted, childScope(minted, minted)]) {
      expect(() => (s.tools as string[]).push("*")).toThrow(TypeError);
      expect(() => (s.disallowedTools as string[]).pop()).toThrow(TypeError);
      expect(() => Object.assign(s, { riskCeiling: "money" })).toThrow(TypeError);
    }
  });

  it("C-26 a PermissionError never holds input content", () => {
    const over: object[] = [
      { tools: [CANARY] },
      { disallowedTools: [CANARY] },
      { dataClearance: CANARY },
      { riskCeiling: CANARY },
      { maxTurns: CANARY },
      { [CANARY]: 1, maxBudget: -1 },
    ];
    const errors = over.map((o) =>
      thrown(() => mintScope(scope(o as Partial<RunScope>)), "permission.invalid_scope"),
    );
    const parent = scope({ tools: ["zzcanary_tool"], spawnDepth: 0 });
    errors.push(thrown(() => childScope(parent, parent), "permission.depth_exceeded"));
    for (const e of errors) {
      const seen = [e.message, String(e.cause), e.stack, JSON.stringify({ ...e })].join("\n");
      expect(seen).not.toContain("zzcanary");
    }
  });
});
