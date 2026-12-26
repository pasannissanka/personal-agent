/**
 * hostd module `mcp/server`: the node MCP server, the kernel's own tools for agentd. It has no transport: a call is a
 * `tool.call` on the child's one socket, and Dispatch checks it before it gets here (ADR-0042). Owning workstream: WS06.
 * Constraints: C-02, C-04, C-11, C-14, C-19.
 * Architecture: docs/architecture/04-tools-permissions-hooks.md, ADR-0006, ADR-0043 (see CONSTRAINTS.md for rules).
 */
import type { CoreToolName, MemoryToolArgs, ModelTier, RunSubagentToolArgs } from "@hn/spec-schema";
import memorySchema from "@hn/specs/tool-args-memory.schema.json";
import runSubagentSchema from "@hn/specs/tool-args-run-subagent.schema.json";
import { validate } from "@hn/validate";
import {
  DispatchError,
  forModel,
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

/** What the model gets of a tool's spec: the description on its own, and the schema. */
function described(generated: Parameters<typeof forModel>[0] & { description: string }) {
  const { description, ...inputSchema } = forModel(generated);
  return { description: String(description), inputSchema };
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
  let over: Over;
  try {
    over = await spawn({
      agent,
      tier: tier === "inherit" ? run.tier : tier,
      scope,
      brief,
      // It can carry whatever the run has seen (C-04).
      briefClass: run.mark,
    });
  } catch (e) {
    const refused = e instanceof DispatchError ? e.code : undefined;
    if (refused === "dispatch.unknown_agent") return badArgs("unknown_agent");
    if (refused === "dispatch.above_clearance") return badArgs("above_clearance");
    const isLimit =
      refused === "dispatch.too_many_subagents" || refused === "dispatch.out_of_turns";
    if (!isLimit) throw e;
    const content = { error: refused.slice("dispatch.".length) };
    return { ...own, status: "failed", code: "unavailable", content };
  }
  const { run: last, end } = over;
  // Never trusted: a model wrote it (C-19). Its class is the last mark, not the one at the start (C-04).
  const { mark: dataClass } = last;
  if (end.by === "host") return { status: "failed", code: "tool_error", dataClass };
  const { outcome, summary, error_code, proposal } = end;
  // hostd has checked the form of `proposal`, which holds the summary too. A Proposal changes nothing here: only
  // `propose` does, after the user's yes (ADR-0049).
  const content = proposal ?? { ...(error_code && { error_code }), ...(summary && { summary }) };
  return outcome === "completed"
    ? { status: "ok", content, dataClass }
    : { status: "failed", code: "tool_error", content, dataClass };
}

/** The core tools that work so far. Dispatch denies every other name. */
export function nodeTools({ memory, agent }: NodeToolsOptions): ToolTable {
  const tools = {
    memory: {
      ...described(memorySchema),
      risk: "draft",
      dataClass: "shareable",
      run: async (args, context) => useMemory(memory, args, context),
    },
    // It changes nothing itself, and each call of the subagent is checked on its own.
    run_subagent: {
      ...described(runSubagentSchema),
      risk: "read",
      dataClass: "shareable",
      run: (args, context) => runSubagent(agent, args, context),
    },
  } satisfies Partial<Record<CoreToolName, HostTool>>;
  return new Map<string, HostTool>(Object.entries(tools));
}
