import type { IpcResponse } from "@hn/spec-schema";
import {
  type FunctionTool,
  type ModelRequest,
  type ModelResponse,
  tool,
} from "@openai/agents-core";
import { fenceUntrusted } from "../context/fence";
import { LoopError } from "./errors";
import type { Waiting } from "./state";
import type { LoopOptions, RunParams } from "./types";

type Result = IpcResponse["result"];
type ToolDefinition = RunParams["tools"][number];
type Args = Record<string, unknown>;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Undefined for any other text. This is only the shape: the host checks what is in it (C-29). */
export function jsonObject(text: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(text);
    return isObject(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

/** What the model reads. Only the codes are the host's own words; all content is untrusted (C-29). */
function textOf(name: string, result: Extract<Result, { status: "ok" | "failed" | "denied" }>) {
  if (result.status === "ok") return fenceUntrusted(name, result.content);
  const line = `${result.status}: ${result.code}`;
  if (result.status === "denied" || result.content === undefined) return line;
  return `${line}\n${fenceUntrusted(name, result.content)}`;
}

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

  constructor(run: RunParams, options: LoopOptions, approved?: Waiting) {
    this.#run = run;
    this.#options = options;
    this.#approved = approved;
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
   *   it gets empty arguments and has its result already.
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
      if (jsonObject(item.arguments)) return { ...item, callId };
      this.#texts.set(callId, "failed: invalid_args");
      return { ...item, callId, arguments: "{}" };
    });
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
    return textOf(name, result);
  }
}
