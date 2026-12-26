/**
 * hostd module `mcp/server`: the node MCP server, the kernel's own tools for agentd. It has no transport: a call is a
 * `tool.call` on the child's one socket, and Dispatch checks it before it gets here (ADR-0042). Owning workstream: WS06.
 * Constraints: C-02, C-04, C-11, C-14, C-19, C-29.
 * Architecture: docs/architecture/04-tools-permissions-hooks.md, ADR-0006, ADR-0043 (see CONSTRAINTS.md for rules).
 */
import type {
  CoreToolName,
  GetEntityToolArgs,
  MemoryToolArgs,
  ModelTier,
  QueryToolArgs,
  RunSubagentToolArgs,
} from "@hn/spec-schema";
import getEntitySchema from "@hn/specs/tool-args-get-entity.schema.json";
import memorySchema from "@hn/specs/tool-args-memory.schema.json";
import querySchema from "@hn/specs/tool-args-query.schema.json";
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
import { type Read, Records, type Refusal, type Store } from "../../store/index";

export interface NodeToolsOptions {
  memory: Memory;
  /** With `entityProjector` among the projectors of its log. */
  store: Store;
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

/**
 * Says that the run gets no record and no field above its limit. It goes by the limit alone: an answer that depends on
 * what was left out would tell something about it (C-04).
 */
const leftOut = ({ limit }: ToolContext) =>
  limit === "local_only" ? {} : { left_out: "above_clearance" };

function toResult(read: Read | Refusal, content: (read: Read) => object): ToolResult {
  if ("error" in read) return { ...badArgs(read.error), dataClass: read.dataClass };
  const { dataClass, isTrusted } = read;
  return {
    status: "ok",
    content: content(read),
    dataClass,
    ...(isTrusted && { trusted: true }),
  };
}

function queryRecords(records: Records, args: unknown, context: ToolContext): ToolResult {
  const parsed = validate("tool-args-query", args);
  if (!parsed.ok) return badArgs();
  return toResult(records.query(parsed.value as QueryToolArgs, context), ({ records, cursor }) => ({
    records,
    ...(cursor && { cursor }),
    ...leftOut(context),
  }));
}

function getEntity(records: Records, args: unknown, context: ToolContext): ToolResult {
  const parsed = validate("tool-args-get-entity", args);
  if (!parsed.ok) return badArgs();
  return toResult(records.get(parsed.value as GetEntityToolArgs, context), ({ records }) => ({
    record: records[0],
    ...leftOut(context),
  }));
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
  // `proposal` stays here until something validates it.
  const { outcome, summary, error_code } = end;
  const content = { ...(error_code && { error_code }), ...(summary && { summary }) };
  return outcome === "completed"
    ? { status: "ok", content, dataClass }
    : { status: "failed", code: "tool_error", content, dataClass };
}

/** The core tools that work so far. Dispatch denies every other name. */
export function nodeTools({ memory, store, agent }: NodeToolsOptions): ToolTable {
  const records = new Records(store);
  const tools = {
    memory: {
      ...forModel(memorySchema),
      risk: "draft",
      dataClass: "shareable",
      run: async (args, context) => useMemory(memory, args, context),
    },
    // Shareable is the least that a call can read. Its result says how private it really is.
    query: {
      ...forModel(querySchema),
      risk: "read",
      dataClass: "shareable",
      run: async (args, context) => queryRecords(records, args, context),
    },
    get_entity: {
      ...forModel(getEntitySchema),
      risk: "read",
      dataClass: "shareable",
      run: async (args, context) => getEntity(records, args, context),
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
