import { describe, expect, it } from "vitest";
import type { Decision } from "../permissions/index";
import { BUILT_IN_HOOKS, HOOK_EVENTS, type Hook, type HookEvent, runHooks } from "./index";

// docs/architecture/04-tools-permissions-hooks.md, "Hooks".
const NAMES = [
  ...["SessionStart", "PreToolUse", "PostToolUse", "SubagentStart"],
  ...["SubagentStop", "PreCompact", "Stop"],
] as HookEvent["name"][];
const ALLOW: Decision = { outcome: "allow" };
const ASK: Decision = { outcome: "ask" };
const HOOK_DENIED = { outcome: "deny", code: "hook_denied" } as const;
const DENIES: Decision[] = (["scope_denied", "depth_exceeded", "rule_denied"] as const).map(
  (code) => ({ outcome: "deny", code }),
);
const INCOMING: Decision[] = [ALLOW, ASK, ...DENIES];
const OUTCOMES = ["allow", "ask", "deny"] as const;
const RANK = { allow: 0, ask: 1, deny: 2 };

const event = (name: string, over: object = {}) => {
  const call = { tool: "query", risk: "read" };
  const extra =
    name === "PreToolUse"
      ? { ...call, args: { list: ["a"] } }
      : name === "PostToolUse"
        ? { ...call, dataClass: "shareable" }
        : {};
  return { name, runId: "run-1", ...extra, ...over } as HookEvent;
};
const hook = (run: () => unknown, on: readonly string[] = NAMES): Hook =>
  ({ on, run }) as unknown as Hook;
const says = (outcome: string, on?: readonly string[]) => hook(() => outcome, on);
const boom = hook(() => {
  throw new Error("boom");
});

describe("hooks", () => {
  it("names the lifecycle events of the architecture", () => {
    expect(HOOK_EVENTS).toEqual(NAMES);
  });

  it("has no built-in hooks yet, in a frozen list that is the default", () => {
    expect(BUILT_IN_HOOKS).toEqual([]);
    expect(Object.isFrozen(BUILT_IN_HOOKS)).toBe(true);
    for (const decision of [ALLOW, ...DENIES]) {
      for (const name of NAMES) expect(runHooks(decision, event(name))).toEqual(decision);
    }
    expect(runHooks(ASK, event("PreToolUse"))).toEqual(ASK);
  });

  it.each(NAMES)("C-12 a hook never widens: %s", (name) => {
    for (const incoming of INCOMING) {
      for (const a of OUTCOMES) {
        for (const b of OUTCOMES) {
          const strictest = Math.max(RANK[incoming.outcome], RANK[a], RANK[b]);
          let expected: unknown = strictest === 0 ? ALLOW : HOOK_DENIED;
          if (strictest === 1 && name === "PreToolUse") expected = ASK;
          if (incoming.outcome === "deny") expected = incoming;
          const result = runHooks(incoming, event(name), [says(a), says(b)]);
          expect(result, `${incoming.outcome} + ${a}, ${b}`).toEqual(expected);
        }
      }
    }
  });

  it.each(NAMES)("with no matching hook only an ask can change: %s", (name) => {
    const others = NAMES.filter((other) => other !== name);
    const hooks = [says("deny", others), hook(boom.run as () => unknown, others), says("deny", [])];
    for (const incoming of INCOMING) {
      // An ask cannot wait after the fact, with or without hooks.
      const late = incoming.outcome === "ask" && name !== "PreToolUse";
      expect(runHooks(incoming, event(name), hooks)).toEqual(late ? HOOK_DENIED : incoming);
    }
  });

  it("runs each matching hook once, and no other", () => {
    const calls: string[] = [];
    const counted = (id: string, on: string[]) =>
      hook(() => {
        calls.push(id);
        return "allow";
      }, on);
    const hooks = [
      counted("one", ["Stop"]),
      counted("twice-listed", ["Stop", "Stop", "PreCompact"]),
      counted("other", ["PreToolUse"]),
    ];
    expect(runHooks(ALLOW, event("Stop"), hooks)).toEqual(ALLOW);
    expect(calls.sort()).toEqual(["one", "twice-listed"]);
  });

  it.each<[string, () => unknown]>([
    ["a throwing hook", boom.run as () => unknown],
    [
      "a hook that throws a non-error",
      () => {
        throw undefined;
      },
    ],
    ["a hook returning undefined", () => undefined],
    ["a hook returning null", () => null],
    ["a hook returning true", () => true],
    ['a hook returning "ALLOW"', () => "ALLOW"],
    ["a hook returning an object", () => ({ outcome: "allow" })],
    ["a hook returning a promise", () => Promise.resolve("allow")],
  ])("C-12 %s denies the call", (_name, run) => {
    const hooks = [hook(run), says("allow")];
    for (const list of [hooks, hooks.toReversed()]) {
      for (const name of NAMES) {
        expect(runHooks(ALLOW, event(name), list)).toEqual(HOOK_DENIED);
      }
      expect(runHooks(ASK, event("PreToolUse"), list)).toEqual(HOOK_DENIED);
      for (const deny of DENIES) {
        expect(runHooks(deny, event("PreToolUse"), list).outcome).toBe("deny");
      }
    }
  });

  // With CEL hooks in P4 (ADR-0028).
  it.todo("C-12 CEL error denies");

  it("C-12 an unknown event name denies the call", () => {
    for (const name of ["PreToolUSe", "PermissionRequest", "", "toString", "__proto__"]) {
      for (const decision of [ALLOW, ASK]) {
        expect(runHooks(decision, event(name), [])).toEqual(HOOK_DENIED);
        expect(runHooks(decision, event(name), [says("allow", [name])])).toEqual(HOOK_DENIED);
      }
    }
  });

  it("C-12 an event that cannot be cloned denies the call", () => {
    for (const args of [{ f: () => 1 }, Symbol("s")]) {
      const bad = event("PreToolUse", { args });
      expect(runHooks(ALLOW, bad, [says("allow")])).toEqual(HOOK_DENIED);
    }
  });

  it("C-12 a malformed incoming decision denies the call", () => {
    const bad = [null, undefined, "allow", {}, { outcome: "yes" }, { outcome: "ALLOW" }];
    for (const decision of bad as unknown as Decision[]) {
      for (const hooks of [[], [says("allow")]]) {
        expect(runHooks(decision, event("PreToolUse"), hooks)).toEqual(HOOK_DENIED);
      }
    }
  });

  it("C-12 a hook cannot change what the caller or a later hook sees", () => {
    const original = event("PreToolUse");
    const passed = structuredClone(original);
    const seen: unknown[] = [];
    const meddle: Hook = {
      on: ["PreToolUse"],
      run: (e) => {
        seen.push(structuredClone(e));
        const mine = e as { tool: string; risk: string; args: { list: string[] } };
        mine.args.list.push("b");
        mine.tool = "solve";
        mine.risk = "money";
        return "allow";
      },
    };
    expect(runHooks(ALLOW, passed, [meddle, meddle])).toEqual(ALLOW);
    expect(seen).toEqual([original, original]);
    expect(passed).toEqual(original);
  });
});
