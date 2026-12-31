/** `hn rules`: the permission rules of the user, through the running hostd (ADR-0050). */
import { visible } from "@hn/spec-runtime";
import { RegistryObject, RiskClass } from "@hn/spec-schema";
import { reject, type Terminal, withHost } from "./client";
import {
  type AskingTerminal,
  makeChange,
  named,
  objectsOf,
  type Preview,
  type Reasons,
  whoseOf,
} from "./objects";

type RuleChange = Extract<Preview["effect"], { kind: "permission" }>["looser"][number];

export interface UserRule {
  id: string;
  /** Not `allow`: such a rule changes nothing, because no rule loosens a default (C-12). */
  effect: "ask" | "deny";
  tools?: string[];
  risk?: RiskClass[];
}

const isId = (text: string) => RegistryObject.shape.id.safeParse(text).success;

/** The arguments after `hn rules add <id>`. Undefined when they are wrong. hostd checks the names of the tools. */
export function parseRule(id: string, [effect, ...rest]: readonly string[]): UserRule | undefined {
  if (!isId(id) || (effect !== "ask" && effect !== "deny")) return undefined;
  const at = rest.indexOf("--risk");
  const tools = at === -1 ? rest : rest.slice(0, at);
  const list = at === -1 ? [] : rest.slice(at + 1);
  const risk = RiskClass.array().safeParse([...new Set(list[0]?.split(","))]);
  const isWrong = list.length !== (at === -1 ? 0 : 1) || !risk.success;
  if (isWrong || tools.some((tool) => tool.startsWith("-"))) return undefined;
  if (tools.length === 0 && risk.data.length === 0) return undefined;
  return {
    id,
    effect,
    ...(tools.length > 0 && { tools }),
    ...(risk.data.length > 0 && { risk: risk.data }),
  };
}

/** One line for each rule. hostd lets only well-formed rules in force. */
function linesOf(body: unknown): string[] {
  const { rules = [] } = body as { rules?: Omit<UserRule, "id">[] };
  return rules.map(({ effect, tools, risk }) => {
    const calls = risk ? ` (${risk.join(", ")})` : "";
    return `  ${effect}: ${tools?.join(", ") ?? "every tool"}${calls}`;
  });
}

export const rules = (terminal: Terminal) =>
  withHost(terminal, async (connection) => {
    const objects = await objectsOf(connection, "permission");
    if (!Array.isArray(objects)) return reject(objects, terminal);
    if (objects.length === 0) terminal.out("There are no rules. The defaults apply.");
    for (const object of objects) {
      const lines = [`${object.id} (${whoseOf(object)})`, ...linesOf(object.body)];
      terminal.out(visible(lines.join("\n")));
    }
    return 0;
  });

/** What gets another answer, with the risk classes that change alike on one line. */
function changesOf(title: string, changes: readonly RuleChange[]): string[] {
  const groups = new Map<string, RuleChange[]>();
  for (const change of changes.toSorted((a, b) => a.tools.localeCompare(b.tools))) {
    const { tools, from, to } = change;
    const key = JSON.stringify([tools, from, to]);
    groups.set(key, [...(groups.get(key) ?? []), change]);
  }
  const lines = [...groups.values()].map((group) => {
    const { tools, from, to } = group[0] as RuleChange;
    const name = tools === "*" ? "every tool" : tools;
    const change = from === to ? `still ${to}` : `from ${from} to ${to}`;
    return `  ${name} (${group.map(({ risk }) => risk).join(", ")}): ${change}`;
  });
  return lines.length === 0 ? [] : [title, ...lines];
}

const reasons: Reasons = ({ code }) => {
  if (code === "not_found") return "There is no such rule any more.";
  if (code === "not_yours") {
    return "You did not make the rule with that name, so you cannot replace or remove it.";
  }
  return code === "invalid_object"
    ? "hostd refused the rule. Name tools as `memory`, `mcp__<server>__<tool>` or `'mcp__<server>__*'`."
    : undefined;
};

/** Shows what the change does. Only a change that takes something away needs a yes. */
const showWith =
  (question: string, { err }: Terminal) =>
  ({ replaces, effect }: Preview) => {
    // hostd answers a change of a rule with nothing else.
    if (effect.kind !== "permission") return question;
    const { looser, stricter } = effect;
    const lines = [...changesOf("Looser:", looser), ...changesOf("Stricter:", stricter)];
    for (const line of lines) err(visible(line));
    if (lines.length === 0) err("No call gets another answer: a default or another rule decides.");
    if (new Set([...looser, ...stricter].map(({ tools }) => tools)).size > 1) {
      err("Where more than one line fits a tool, its full name counts, else the longest pattern.");
    }
    return replaces !== null || looser.length > 0 ? question : undefined;
  };

export const addRule = ({ id, ...rule }: UserRule, terminal: AskingTerminal) =>
  withHost(terminal, (connection) => {
    // hostd takes each version once. The user never sees it.
    const version = `1.0.${Date.now()}`;
    const body = { rules: [rule] };
    const change = { action: "add", kind: "permission", id, version, body } as const;
    const show = showWith("Replace your rule?", terminal);
    return makeChange(
      connection,
      change,
      { kind: "permission", show, done: "The rule is in force.", reasons },
      terminal,
    );
  });

export const removeRule = (id: string, terminal: AskingTerminal) =>
  withHost(terminal, async (connection) => {
    const objects = await objectsOf(connection, "permission");
    if (!Array.isArray(objects)) return reject(objects, terminal);
    const rule = named(objects, id);
    if (!rule) {
      terminal.err("There is no such rule. `hn rules` lists them.");
      return 1;
    }
    const change = { action: "retire", ref: rule.ref } as const;
    const show = showWith("Remove your rule?", terminal);
    return makeChange(
      connection,
      change,
      { kind: "permission", show, done: "The rule is removed.", reasons },
      terminal,
    );
  });
