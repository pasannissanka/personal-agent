/**
 * hostd module `mcp/server`: the node MCP server, the kernel's own tools for agentd. It has no transport: a call is a
 * `tool.call` on the child's one socket, and Dispatch checks it before it gets here (ADR-0042). Owning workstream: WS06.
 * Constraints: C-02, C-04, C-11, C-13, C-14, C-19, C-29.
 * Architecture: docs/architecture/04-tools-permissions-hooks.md, ADR-0006, ADR-0043, ADR-0051 (see CONSTRAINTS.md for rules).
 */
import type {
  AskUserToolArgs,
  CoreToolName,
  DataClass,
  GetEntityToolArgs,
  MemoryToolArgs,
  ModelTier,
  QueryToolArgs,
  RunSubagentToolArgs,
  SolveToolArgs,
} from "@hn/spec-schema";
import askUserSchema from "@hn/specs/tool-args-ask-user.schema.json";
import getEntitySchema from "@hn/specs/tool-args-get-entity.schema.json";
import memorySchema from "@hn/specs/tool-args-memory.schema.json";
import proposeSchema from "@hn/specs/tool-args-propose.schema.json";
import querySchema from "@hn/specs/tool-args-query.schema.json";
import runSubagentSchema from "@hn/specs/tool-args-run-subagent.schema.json";
import solveSchema from "@hn/specs/tool-args-solve.schema.json";
import { type Issue, validate } from "@hn/validate";
import {
  DispatchError,
  forModel,
  type HostTool,
  isMorePrivate,
  type Over,
  type ToolContext,
  type ToolResult,
  type ToolTable,
} from "../../harness/dispatch/index";
import { type Memory, MemoryError } from "../../harness/memory/index";
import type { RunScope } from "../../harness/permissions/index";
import {
  type Problem,
  type Proposals,
  parseProposal,
  saysMoney,
} from "../../harness/proposals/index";
import { marksOf } from "../../harness/questions/index";
import type { Outcome, Solver } from "../../harness/solver/index";
import { type Read, Records, type Refusal, type Store } from "../../store/index";

export interface NodeToolsOptions {
  memory: Memory;
  /** With `entityProjector` among the projectors of its log. */
  store: Store;
  /** Without it there is no `propose`. */
  proposals?: Proposals;
  /** Without it there is no `solve`. */
  solver?: Solver;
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

const MAX_ISSUES = 8;
const MAX_PATH = 128;

const refused = (content: object, dataClass: DataClass) =>
  ({ status: "failed", code: "invalid_args", content, dataClass, trusted: true }) as const;
const problemOf = ({ error, ...where }: Problem, dataClass: DataClass) =>
  refused({ error, ...where }, dataClass);
/** Where the arguments are wrong. The paths can hold keys that the model wrote. */
const issuesOf = (issues: readonly Issue[]) =>
  refused(
    {
      error: "invalid",
      issues: issues
        .slice(0, MAX_ISSUES)
        .map(({ path, code }) => ({ path: path.join(".").slice(0, MAX_PATH), code })),
    },
    "shareable",
  );

function proposeTool(proposals: Proposals) {
  return {
    ...described(proposeSchema),
    // hostd says so, never the model (C-13). What is wrong with bad arguments is for `check` to say.
    risk: (args) => {
      const { proposal } = parseProposal(args);
      if (proposal && saysMoney(proposal)) return "money";
      const deletes = proposal?.changes.some(({ op }) => op === "delete");
      return deletes ? "irreversible" : "reversible";
    },
    dataClass: "shareable",
    check: (args, author) => {
      const { proposal, issues } = parseProposal(args);
      if (!proposal) return issuesOf(issues);
      const checked = proposals.check(proposal, author);
      return "problem" in checked ? problemOf(checked.problem, checked.dataClass) : checked;
    },
    run: async (args, author) => {
      const { proposal, issues } = parseProposal(args);
      if (!proposal) return issuesOf(issues);
      // Dispatch runs it only after a yes, and the yes has a basis (ADR-0051).
      if (author.basis === undefined) throw new Error("propose without an approval");
      const done = proposals.apply(proposal, author, author.basis);
      if ("problem" in done) return problemOf(done.problem, done.dataClass);
      const { records, dataClass } = done;
      return { status: "ok", content: { records }, dataClass, trusted: true };
    },
  } satisfies HostTool;
}

async function solve(solver: Solver, args: unknown, { limit }: ToolContext): Promise<ToolResult> {
  const parsed = validate("tool-args-solve", args);
  if (!parsed.ok) return issuesOf(parsed.issues);
  const outcome: Outcome = await solver.solve(parsed.value as SolveToolArgs, { limit });
  const { dataClass, isTrusted } = outcome;
  const source = { dataClass, ...(isTrusted && { trusted: true as const }) };
  if ("answer" in outcome) return { status: "ok", content: outcome.answer, ...source };
  if ("problem" in outcome) {
    return { status: "failed", code: "invalid_args", content: outcome.problem, ...source };
  }
  const { failure } = outcome;
  return failure === "limit"
    ? { status: "failed", code: "tool_error", content: { error: "limit" }, ...source }
    : { status: "failed", code: failure, ...source };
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

/** Runs once the user has answered. The answer is a tool result like any other, so it can approve nothing (C-13). */
function askUser(args: unknown, { answer, limit }: ToolContext): ToolResult {
  const parsed = validate("tool-args-ask-user", args);
  if (!parsed.ok || !answer) throw new Error("a question without an answer");
  const { choices } = parsed.value as AskUserToolArgs;
  const marks = marksOf(answer);
  // Else the gateway would refuse every further model call of the run (C-04).
  if (isMorePrivate(marks.dataClass, limit)) {
    return { ...own, status: "failed", code: "unavailable", content: { error: "above_clearance" } };
  }
  const content =
    answer.kind === "choice" ? { choice: choices?.[answer.index] } : { answer: answer.text };
  return { ...marks, status: "ok", content };
}

/** The core tools that work so far. Dispatch denies every other name. */
export function nodeTools({
  memory,
  store,
  proposals,
  solver,
  agent,
}: NodeToolsOptions): ToolTable {
  const records = new Records(store);
  const tools = {
    memory: {
      ...described(memorySchema),
      risk: "draft",
      dataClass: "shareable",
      run: async (args, context) => useMemory(memory, args, context),
    },
    // Shareable is the least that a call can read. Its result says how private it really is.
    query: {
      ...described(querySchema),
      risk: "read",
      dataClass: "shareable",
      run: async (args, context) => queryRecords(records, args, context),
    },
    get_entity: {
      ...described(getEntitySchema),
      risk: "read",
      dataClass: "shareable",
      run: async (args, context) => getEntity(records, args, context),
    },
    ...(proposals && { propose: proposeTool(proposals) }),
    ...(solver && {
      solve: {
        ...described(solveSchema),
        risk: "read" as const,
        dataClass: "shareable" as const,
        run: async (args: unknown, context: ToolContext) => solve(solver, args, context),
      },
    }),
    // It changes nothing itself, and each call of the subagent is checked on its own.
    run_subagent: {
      ...described(runSubagentSchema),
      risk: "read",
      dataClass: "shareable",
      run: (args, context) => runSubagent(agent, args, context),
    },
    // It reads what the user answers. How private that is, its result says.
    ask_user: {
      ...described(askUserSchema),
      risk: "read",
      dataClass: "shareable",
      asks: true,
      run: async (args, context) => askUser(args, context),
    },
  } satisfies Partial<Record<CoreToolName, HostTool>>;
  return new Map<string, HostTool>(Object.entries(tools));
}
