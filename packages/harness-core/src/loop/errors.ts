import { LlmError } from "@hn/llm";
import { MaxTurnsExceededError, ModelBehaviorError, ToolCallError } from "@openai/agents-core";

export type LoopErrorCode = "STATE_INVALID" | "STATE_TOO_LARGE" | "HOST_BROKE_CONTRACT";

export class LoopError extends Error {
  override readonly name = "LoopError";
  readonly code: LoopErrorCode;

  constructor(code: LoopErrorCode) {
    super(code);
    this.code = code;
  }
}

/** The code for the host. Never a message: it can hold what the user or the model wrote (C-26). */
export function codeOf(error: unknown): string {
  if (error instanceof ToolCallError) return codeOf(error.error);
  if (error instanceof LoopError) return error.code;
  if (error instanceof LlmError) return error.code.toUpperCase().replaceAll(".", "_");
  if (error instanceof MaxTurnsExceededError) return "MAX_TURNS";
  if (error instanceof ModelBehaviorError) return "MODEL_BEHAVIOR";
  return "INTERNAL";
}
