import type { IpcResponse } from "@hn/spec-schema";
import {
  type FunctionTool,
  type ModelRequest,
  type ModelResponse,
  tool,
} from "@openai/agents-core";
import { fenceUntrusted } from "../context/fence";
import { isObject, isTooDeep, parsed, repairArgs, type Wrong, wrongArgs } from "./args";
import { LoopError } from "./errors";
import type { Waiting } from "./state";
import type { LoopOptions, RunParams } from "./types";

type Result = IpcResponse["result"];
type ToolDefinition = RunParams["tools"][number];
type Args = Record<string, unknown>;

/** Undefined for any other text. This is only the shape: the host checks what is in it (C-29). */
export function jsonObject(text: string): Record<string, unknown> | undefined {
  const value = parsed(text);
  return isObject(value) ? value : undefined;
}

/** What the model reads. Only the codes are the host's own words; all content is untrusted (C-29). */
function textOf(name: string, result: Extract<Result, { status: "ok" | "failed" | "denied" }>) {
  if (result.status === "ok") return fenceUntrusted(name, result.content);
  const line = `${result.status}: ${result.code}`;
  if (result.status === "denied" || result.content === undefined) return line;
  return `${line}\n${fenceUntrusted(name, result.content)}`;
}

/** The model wrote the names in it, and the schema can be another server's (C-29). */
const reasonOf = (name: string, wrong: Wrong[]) =>
  wrong.length === 0 ? "" : `\n${fenceUntrusted(name, { wrong })}`;
const NO_OBJECT: Wrong[] = [{ field: "arguments", expects: { type: "object" } }];

/**
 * The run's tools for the SDK. Each call goes to the host, which decides and executes. The SDK asks whether a call
 * needs an approval before it runs it, so the host is asked at that point: `interrupted` pauses the run, and any other
 * result is kept until the SDK wants it.
 */
export class HostTools {
  readonly tools: FunctionTool[];
  /** The call that the host wants an approval for. No call goes out after it. */
  waiting: Waiting | undefined;
  /** The host does not know the run any more. */
  gone = false;
  readonly #run: RunParams;
  readonly #options: LoopOptions;
  #approved: Waiting | undefined;
  /** What the model gets for a call, by the id that the SDK has for it. */
  readonly #texts = new Map<string, string>();
  readonly #schemas: ReadonlyMap<string, Args>;

  constructor(run: RunParams, options: LoopOptions, approved?: Waiting) {
    this.#run = run;
    this.#options = options;
    this.#approved = approved;
    this.#schemas = new Map(run.tools.map(({ name, input_schema }) => [name, input_schema]));
    this.tools = run.tools.map((definition) => this.#tool(definition));
  }

  #tool({ name, description, input_schema }: ToolDefinition): FunctionTool {
    return tool({
      name,
      description,
      parameters: input_schema as never,
      strict: false,
      // An error ends the run. By default the SDK tells the model about it and goes on.
      errorFunction: null,
      needsApproval: async (_context, args, id) => !(await this.#isDone(name, args, id)),
      execute: async (args, _context, details) => {
        const id = details?.toolCall?.callId;
        // Approved already, and the host wants another approval.
        if (!(await this.#isDone(name, args, id))) throw new LoopError("HOST_BROKE_CONTRACT");
        return this.#texts.get(id as string);
      },
    }) as FunctionTool;
  }

  /**
   * Makes the calls of an answer safe for the SDK.
   * - Some servers use an id again in a later turn, and the SDK then fails the run. Such an id gets a number.
   * - A call whose arguments are not a JSON object never reaches the host. The SDK would wait for an approval of it, so
   *   it gets empty arguments and has its result already. So does one that is too deep for the SDK.
   * - Text where the tool wants another value becomes that value. This is the place for it, so that the host, the
   *   history and a paused run all have the same call (C-13).
   */
  prepare({ input }: ModelRequest, output: ModelResponse["output"]): ModelResponse["output"] {
    const before = typeof input === "string" ? [] : input;
    const used = new Set(before.map((item) => ("callId" in item ? item.callId : undefined)));
    return output.map((item) => {
      if (item.type !== "function_call") return item;
      let callId = item.callId;
      for (let n = 2; used.has(callId); n++) callId = `${item.callId}_${n}`;
      used.add(callId);
      // Some servers send nothing for a tool without parameters.
      if (item.arguments === "") return { ...item, callId, arguments: "{}" };
      const text = this.#repaired(item.name, item.arguments);
      if (text !== undefined) return { ...item, callId, arguments: text };
      this.#texts.set(callId, `failed: invalid_args${reasonOf(item.name, NO_OBJECT)}`);
      return { ...item, callId, arguments: "{}" };
    });
  }

  /** The same text when there is nothing to repair. Undefined when no call can come of it. */
  #repaired(name: string, text: string): string | undefined {
    const value = parsed(text);
    // The arguments are an object themselves, so they can come as text too.
    const args = typeof value === "string" ? jsonObject(value) : value;
    if (!isObject(args) || isTooDeep(args)) return undefined;
    const next = repairArgs(args, this.#schemas.get(name) ?? {});
    if (next === value) return text;
    return isTooDeep(next) ? undefined : JSON.stringify(next);
  }

  /** Whether there is a result for the call. */
  async #isDone(name: string, args: unknown, id: string | undefined): Promise<boolean> {
    if (id === undefined) throw new LoopError("HOST_BROKE_CONTRACT");
    if (this.#texts.has(id)) return true;
    if (this.waiting) return false;
    const result = await this.#send(name, args as Args, id);
    if (result === undefined) return false;
    this.#texts.set(id, result);
    return true;
  }

  async #send(name: string, args: Args, id: string): Promise<string | undefined> {
    const { host, newId, signal } = this.#options;
    signal.throwIfAborted();
    const again = this.#approved?.tool_call === id ? this.#approved : undefined;
    this.#approved = undefined;
    const call_id = again?.call_id ?? newId();
    const result = await host.call("tool.call", {
      handle: this.#run.handle,
      call_id,
      tool: name,
      args,
      ...(again && { approval_id: again.approval_id }),
    });
    if (result.status === "interrupted") {
      this.waiting = { approval_id: result.approval_id, tool_call: id, call_id };
      return undefined;
    }
    if (result.status === "ack" || result.status === "answered") {
      throw new LoopError("HOST_BROKE_CONTRACT");
    }
    if (result.status === "denied" && /^handle_/.test(result.code)) {
      this.gone = true;
      throw new Error("gone");
    }
    const isInvalid = result.status === "failed" && result.code === "invalid_args";
    if (!isInvalid) return textOf(name, result);
    const patterns = !name.includes("__");
    const wrong = wrongArgs(args, this.#schemas.get(name) ?? {}, { patterns });
    return textOf(name, result) + reasonOf(name, wrong);
  }
}
