/** `hn rules`: the permission rules of the user, through the running hostd (ADR-0050). */
import { RegistryObject, RiskClass } from "@hn/spec-schema";
import type { LocalConnection, LocalResult } from "../transport/index";
import { all, reject, type Terminal, visible, withHost } from "./client";

type LocalObject = Extract<LocalResult, { status: "objects" }>["items"][number];
type Preview = Extract<LocalResult, { status: "change" }>;
type RuleChange = Extract<Preview["effect"], { kind: "permission" }>["looser"][number];

/** For a command that can ask before it changes something. */
export interface AskingTerminal extends Terminal {
  confirm: (question: string) => Promise<boolean>;
}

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

const allRules = ({ request }: LocalConnection) =>
  all<LocalObject>((from) => request("object.list", { kind: "permission", ...from }));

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
    const objects = await allRules(connection);
    if (!Array.isArray(objects)) return reject(objects, terminal);
    if (objects.length === 0) terminal.out("There are no rules. The defaults apply.");
    for (const { id, author, body } of objects) {
      const whose = author === "user" ? "yours" : `from ${author}`;
      terminal.out(visible([`${id} (${whose})`, ...linesOf(body)].join("\n")));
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

function whyNot(answer: LocalResult, terminal: Terminal): 1 {
  if (answer.status !== "refused") return reject(answer, terminal);
  const why: Partial<Record<typeof answer.code, string>> = {
    not_found: "There is no such rule any more.",
    not_yours: "You did not make the rule with that name, so you cannot replace or remove it.",
    changed: "The rules have changed since, so nothing was done. Try again.",
    invalid_object:
      "hostd refused the rule. Name tools as `memory`, `mcp__<server>__<tool>` or `'mcp__<server>__*'`.",
  };
  const text = why[answer.code];
  if (text === undefined) return reject(answer, terminal);
  terminal.err(text);
  return 1;
}

/** Shows what the change does, asks when it takes something away, and makes exactly that change. */
async function apply(
  { request }: LocalConnection,
  change: Parameters<typeof request<"object.preview">>[1]["change"],
  terminal: AskingTerminal,
): Promise<number> {
  const { out, err, confirm } = terminal;
  const preview = await request("object.preview", { change });
  if (preview.status !== "change" || preview.effect.kind !== "permission") {
    return whyNot(preview, terminal);
  }
  const { looser, stricter } = preview.effect;
  const lines = [...changesOf("Looser:", looser), ...changesOf("Stricter:", stricter)];
  for (const line of lines) err(visible(line));
  if (lines.length === 0) err("No call gets another answer: a default or another rule decides.");
  if (new Set([...looser, ...stricter].map(({ tools }) => tools)).size > 1) {
    err("Where more than one line fits a tool, its full name counts, else the longest pattern.");
  }
  if (preview.replaces !== null || looser.length > 0) {
    const question = change.action === "add" ? "Replace your rule?" : "Remove your rule?";
    if (!(await confirm(question))) {
      err("Nothing was changed.");
      return 1;
    }
  }
  const { change_hash } = preview;
  const answer = await request("object.apply", { change, change_hash });
  if (answer.status !== "ack") return whyNot(answer, terminal);
  out(change.action === "add" ? "The rule is in force." : "The rule is removed.");
  return 0;
}

export const addRule = ({ id, ...rule }: UserRule, terminal: AskingTerminal) =>
  withHost(terminal, (connection) => {
    // hostd takes each version once. The user never sees it.
    const version = `1.0.${Date.now()}`;
    const body = { rules: [rule] };
    return apply(connection, { action: "add", kind: "permission", id, version, body }, terminal);
  });

export const removeRule = (id: string, terminal: AskingTerminal) =>
  withHost(terminal, async (connection) => {
    const objects = await allRules(connection);
    if (!Array.isArray(objects)) return reject(objects, terminal);
    const named = objects.filter((object) => object.id === id);
    const rule = named.find(({ author }) => author === "user") ?? named[0];
    if (!rule) {
      terminal.err("There is no such rule. `hn rules` lists them.");
      return 1;
    }
    return apply(connection, { action: "retire", ref: rule.ref }, terminal);
  });
