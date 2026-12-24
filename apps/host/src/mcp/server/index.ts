/**
 * hostd module `mcp/server`: the node MCP server, the kernel's own tools for agentd. It has no transport: a call is a
 * `tool.call` on the child's one socket, and Dispatch checks it before it gets here (ADR-0042). Owning workstream: WS06.
 * Constraints: C-02, C-04, C-11, C-14, C-19.
 * Architecture: docs/architecture/04-tools-permissions-hooks.md, ADR-0006, ADR-0043 (see CONSTRAINTS.md for rules).
 */
import {
  type CoreToolName,
  DataClass,
  type MemoryToolArgs,
  type ModelTier,
  type RunSubagentToolArgs,
} from "@hn/spec-schema";
import memorySchema from "@hn/specs/tool-args-memory.schema.json";
import runSubagentSchema from "@hn/specs/tool-args-run-subagent.schema.json";
import { validate } from "@hn/validate";
import {
  DispatchError,
  type HostTool,
  type Over,
  type ToolContext,
  type ToolResult,
  type ToolTable,
} from "../../harness/dispatch/index";
import { type Memory, MemoryError } from "../../harness/memory/index";
import type { RunScope } from "../../harness/permissions/index";

export interface NodeToolsOptions {
  memory: Memory;
  /** What an agent's definition asks for. Undefined when there is no such agent. */
  agent: (id: string) => { tier: ModelTier; scope: RunScope } | undefined;
}

/** Written by the host alone. */
const own = { dataClass: "shareable", trusted: true } as const;
const badArgs = (error?: string): ToolResult => ({
  ...own,
  status: "failed",
  code: "invalid_args",
  ...(error && { content: { error } }),
});

/** What the model gets of a generated schema: the description on its own, and none of our `x-hn-` marks (C-18). */
function forModel(generated: { $schema: string; $id: string; description: string }) {
  const { $schema: _, $id: __, description, ...schema } = generated;
  const text = JSON.stringify(schema, (key, value) =>
    key.startsWith("x-hn-") ? undefined : value,
  );
  return { description, inputSchema: JSON.parse(text) as Record<string, unknown> };
}

/** The fields that go with each action. */
const FIELDS = { view: [], write: ["text", "global"], remove: ["id"] } as const;

function useMemory(memory: Memory, args: unknown, { run }: ToolContext): ToolResult {
  const parsed = validate("tool-args-memory", args);
  if (!parsed.ok) return badArgs();
  const { action, ...fields } = parsed.value as MemoryToolArgs;
  const known: readonly string[] = FIELDS[action];
  if (Object.keys(fields).some((key) => !known.includes(key))) return badArgs();
  const { text, id } = fields;
  try {
    if (action === "view") return memory.view(run);
    if (action === "write" && text !== undefined) {
      const entry = memory.write(run, { text, global: fields.global === true });
      return { ...own, status: "ok", content: { id: entry.id, state: entry.state } };
    }
    if (action === "remove" && id !== undefined) {
      memory.remove(run, id);
      return { ...own, status: "ok", content: { id } };
    }
    return badArgs();
  } catch (e) {
    if (!(e instanceof MemoryError) || e.code === "memory.invalid_event") throw e;
    const code = e.code === "memory.full" ? "tool_error" : "invalid_args";
    return { ...own, status: "failed", code, content: { error: e.code } };
  }
}

const isMorePrivate = (a: DataClass, b: DataClass) =>
  DataClass.options.indexOf(a) < DataClass.options.indexOf(b);

async function runSubagent(
  agentOf: NodeToolsOptions["agent"],
  args: unknown,
  { run, spawn }: ToolContext,
): Promise<ToolResult> {
  const parsed = validate("tool-args-run-subagent", args);
  if (!parsed.ok) return badArgs();
  const { agent, brief } = parsed.value as RunSubagentToolArgs;
  const definition = agentOf(agent);
  if (!definition) return badArgs("unknown_agent");
  const { scope, tier } = definition;
  // The brief can carry whatever the run has seen (C-04).
  if (isMorePrivate(run.mark, scope.dataClearance)) return badArgs("above_clearance");
  let over: Over;
  try {
    over = await spawn({
      agent,
      tier: tier === "inherit" ? run.tier : tier,
      scope,
      brief,
      briefClass: run.mark,
    });
  } catch (e) {
    if (!(e instanceof DispatchError)) throw e;
    if (e.code === "dispatch.unknown_agent") return badArgs("unknown_agent");
    if (e.code !== "dispatch.too_many_subagents") throw e;
    const content = { error: "too_many_subagents" };
    return { ...own, status: "failed", code: "unavailable", content };
  }
  const { run: last, end } = over;
  // Never trusted: a model wrote it (C-19). Its class is the last mark, not the one at the start (C-04).
  const { mark: dataClass } = last;
  if (end.by === "host") return { status: "failed", code: "tool_error", dataClass };
  // `proposal` stays here until something validates it.
  const { outcome, summary, error_code } = end;
  const content = { ...(error_code && { error_code }), ...(summary && { summary }) };
  return outcome === "completed"
    ? { status: "ok", content, dataClass }
    : { status: "failed", code: "tool_error", content, dataClass };
}

/** The core tools that work so far. Dispatch denies every other name. */
export function nodeTools({ memory, agent }: NodeToolsOptions): ToolTable {
  const tools = {
    memory: {
      ...forModel(memorySchema),
      risk: "draft",
      dataClass: "shareable",
      run: async (args, context) => useMemory(memory, args, context),
    },
    // It changes nothing itself, and each call of the subagent is checked on its own.
    run_subagent: {
      ...forModel(runSubagentSchema),
      risk: "read",
      dataClass: "shareable",
      run: (args, context) => runSubagent(agent, args, context),
    },
  } satisfies Partial<Record<CoreToolName, HostTool>>;
  return new Map<string, HostTool>(Object.entries(tools));
}
