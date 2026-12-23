export type LlmErrorCode =
  | "llm.no_socket"
  | "llm.draft_routing"
  | "llm.unknown_job"
  | "llm.no_parent"
  | "llm.queued"
  | "llm.refused"
  | "llm.unavailable"
  | "llm.bad_response"
  | "llm.aborted"
  | "llm.cassette_invalid"
  | "llm.cassette_miss";

/** Messages never hold prompt text, model output or a provider's own error text (C-26). */
export class LlmError extends Error {
  override readonly name = "LlmError";
  readonly code: LlmErrorCode;

  constructor(code: LlmErrorCode, detail: string) {
    super(`${code}: ${detail}`);
    this.code = code;
  }
}
