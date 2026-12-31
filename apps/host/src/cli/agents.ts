/** `hn agents`: the agents of the node and the user's own ones, through the running hostd (ADR-0050). */
import { readFileSync, statSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { visible } from "@hn/spec-runtime";
import { type AgentDefinition, type DataClass, RegistryObject } from "@hn/spec-schema";
import { validate } from "@hn/validate";
import { reject, type Terminal, withHost } from "./client";
import {
  type AskingTerminal,
  type LocalObject,
  makeChange,
  named,
  objectsOf,
  type Preview,
  type Reasons,
  whoseOf,
} from "./objects";

type Grants = NonNullable<Extract<Preview["effect"], { kind: "agent" }>["after"]>;
interface AgentFile {
  id: string;
  version: string;
  body: AgentDefinition;
}

/** Below what one event of hostd holds. */
const MAX_FILE = 200 * 1024;
const MAX_ISSUES = 10;
/** The fields of a body that the grants of hostd show. */
const GRANTED: readonly string[] = [
  "tools",
  "disallowedTools",
  "model",
  "dataClearance",
  "riskCeiling",
  "promptClass",
  "maxTurns",
  "maxBudget",
] satisfies (keyof AgentDefinition)[];

const indented = (text: string) => visible(text).replaceAll("\n", "\n    ");
const listOf = (names: readonly string[]) => names.join(", ") || "none";

export const agents = (terminal: Terminal) =>
  withHost(terminal, async (connection) => {
    const objects = await objectsOf(connection, "agent");
    if (!Array.isArray(objects)) return reject(objects, terminal);
    if (objects.length === 0) terminal.out("There are no agents.");
    for (const object of objects) {
      const { description, tools } = object.body as { description?: unknown; tools?: unknown };
      terminal.out(`${object.id} ${object.version} (${whoseOf(object)})`);
      if (typeof description === "string") terminal.out(`    ${indented(description)}`);
      if (Array.isArray(tools)) terminal.out(`    tools: ${visible(listOf(tools.map(String)))}`);
    }
    return 0;
  });

/** The agent in a file of registry JSON. Its author, pack, state and hash do not count: hostd sets them. */
function readAgent(file: string, { err }: Terminal): AgentFile | undefined {
  let value: unknown;
  try {
    if (statSync(file).size > MAX_FILE) {
      err(`The file is too large: more than ${MAX_FILE / 1024} KiB.`);
      return undefined;
    }
    value = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    err(error instanceof SyntaxError ? "The file is not JSON." : "The file cannot be read.");
    return undefined;
  }
  const object = RegistryObject.pick({ kind: true, id: true, version: true, body: true })
    .strip()
    .safeParse(value);
  if (!object.success || object.data.kind !== "agent") {
    err('The file is no agent: it needs `"kind": "agent"`, an `id`, a `version` and a `body`.');
    return undefined;
  }
  const checked = validate("agent-definition", object.data.body);
  if (!checked.ok) {
    err("The body of the agent is not valid:");
    for (const { code, path } of checked.issues.slice(0, MAX_ISSUES)) {
      err(visible(`  ${["body", ...path].join(".")}: ${code}`));
    }
    return undefined;
  }
  return { ...object.data, body: checked.value as AgentDefinition };
}

const WHERE: Record<DataClass, string> = {
  local_only: "only a model on this machine may read it",
  pseudonymizable: "a cloud model may read it, if your model routing allows this class",
  shareable: "a cloud model may read it",
};

const linesOf = (grants: Grants) => ({
  tools: listOf(grants.tools),
  "never these tools": listOf(grants.disallowed_tools),
  "may see data up to": grants.data_clearance,
  "risk of its calls up to": grants.risk_ceiling,
  "model tier": grants.tier,
  "limits of one run": `${grants.max_turns} turns, $${grants.max_budget_usd}`,
  "class of its prompt and description": `${grants.prompt_class}: ${WHERE[grants.prompt_class]}`,
});

/** One line for each thing that the agent may do, with what it was before where that differs. */
function grantLines(before: Grants | null, after: Grants): string[] {
  const was: Record<string, string> = before ? linesOf(before) : {};
  return Object.entries(linesOf(after)).map(([name, value]) => {
    const old = was[name];
    return `  ${name}: ${old === undefined || old === value ? value : `${value} (before: ${old})`}`;
  });
}

/** What else differs from the agent that is replaced: hostd compares only what an agent may do. */
function restOf(before: LocalObject["body"], after: AgentDefinition): string[] {
  const [old, next] = [before as Record<string, unknown>, after as Record<string, unknown>];
  return [...new Set([...Object.keys(old), ...Object.keys(next)])].filter(
    (key) => !GRANTED.includes(key) && !isDeepStrictEqual(old[key], next[key]),
  );
}

/** Shows the new agent whole. What it may do comes from hostd, the rest from the file. */
function showNew(
  { id, version, body }: AgentFile,
  { replaces, effect }: Preview,
  old: LocalObject | undefined,
  { err }: Terminal,
): string {
  // The prompt first, so that what the agent may do stands right above the question.
  const { description, prompt, ...others } = body;
  err(`description:\n    ${indented(description)}`);
  err(`prompt:\n    ${indented(prompt)}`);
  err(`${id} ${version}${old ? `, instead of ${old.version}` : ""}`);
  const { before, after } = effect.kind === "agent" ? effect : { before: null, after: null };
  if (after) for (const line of grantLines(before, after)) err(visible(line));
  for (const [name, value] of Object.entries(others)) {
    if (!GRANTED.includes(name)) err(visible(`  ${name}: ${listOf([value].flat().map(String))}`));
  }
  if (replaces === null) return "Add this agent?";
  const isSame = isDeepStrictEqual(before, after);
  if (isSame) err("What it may do stays the same.");
  // The list is older than the preview, so the one that is replaced can be missing from it.
  const rest = old ? restOf(old.body, body) : ["not known"];
  if (rest.length > 0)
    err(visible(`${isSame ? "Only this differs" : "Also different"}: ${rest.join(", ")}`));
  else if (isSame) err("Nothing differs but the version.");
  return "Replace your agent?";
}

const DETAILS: Readonly<Record<string, string>> = {
  "agent.unknown_tool": "It lists a tool that this node does not have.",
  "agent.forbidden_tool":
    "Only the agents of Home Node may start others, so it cannot list `run_subagent`.",
  "agent.unknown_output_schema": "Its outputSchema names no spec of this version.",
  "registry.version_exists": "You added this version before. Give the changed agent a new version.",
};
const reasons: Reasons = ({ code, detail }) => {
  if (code === "not_found") return "There is no such agent any more.";
  if (code === "not_yours") {
    return "You did not add the agent with that name, so you cannot replace or remove it. Choose another id.";
  }
  if (code !== "invalid_object") return undefined;
  return `hostd refused the agent. ${DETAILS[detail ?? ""] ?? `The reason is ${detail ?? code}.`}`;
};

/** Always asks: an agent brings a prompt, tools and a clearance. */
export async function addAgent(file: string, terminal: AskingTerminal): Promise<number> {
  const agent = readAgent(file, terminal);
  if (!agent) return 1;
  return withHost(terminal, async (connection) => {
    const objects = await objectsOf(connection, "agent");
    if (!Array.isArray(objects)) return reject(objects, terminal);
    const change = { action: "add", kind: "agent", ...agent } as const;
    const show = (preview: Preview) =>
      showNew(
        agent,
        preview,
        objects.find(({ ref }) => ref === preview.replaces),
        terminal,
      );
    return makeChange(
      connection,
      change,
      { kind: "agent", show, done: "The agent is in force.", reasons },
      terminal,
    );
  });
}

export const removeAgent = (id: string, terminal: AskingTerminal) =>
  withHost(terminal, async (connection) => {
    const objects = await objectsOf(connection, "agent");
    if (!Array.isArray(objects)) return reject(objects, terminal);
    const agent = named(objects, id);
    if (!agent) {
      terminal.err("There is no such agent. `hn agents` lists them.");
      return 1;
    }
    const change = { action: "retire", ref: agent.ref } as const;
    const show = () => `Remove your agent ${agent.id} ${agent.version}?`;
    return makeChange(
      connection,
      change,
      { kind: "agent", show, done: "The agent is removed.", reasons },
      terminal,
    );
  });
