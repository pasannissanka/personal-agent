import { LlmError } from "@hn/llm";
import {
  type AgentInputItem,
  type ModelRequest,
  type ModelResponse,
  user,
} from "@openai/agents-core";
import { z } from "zod";
import { fenceUntrusted } from "../context/fence";
import { LoopError } from "./errors";
import type { RunParams } from "./types";

/** What stands in for the older part of a run. It goes into the paused state (ADR-0034). */
export const Compacted = z.strictObject({
  /** The items after the brief and before this one are replaced. The SDK's own state keeps all of them. */
  up_to: z.int().min(2),
  summary: z.string(),
  /** Every record id of the replaced part, oldest first. A model can drop one, so the summary alone is not enough. */
  ids: z.array(z.string()),
});
export type Compacted = z.infer<typeof Compacted>;

/** The parts of the limit that the newest turns, the summary and the list of ids may use. */
const SHARE = 1 / 4;
/** Less than this part of the limit is not worth a model call. */
const MIN_GAIN = 1 / 8;
/** Without a count from the provider: about four bytes of English for a token. */
const TOKENS_PER_BYTE = 1 / 4;
const TOKENS_PER_ID = 20;
const FENCE = /<untrusted source="[^"]*">\n(.*)\n<\/untrusted>/g;
/** Tools whose results others wrote. The prompt asks to keep their facts apart; the host's mark does not need it (C-19). */
const OUTSIDE = /^(?:mcp__|run_subagent$)/;
const RECORD_ID = /\b[0-7][0-9A-HJKMNP-TV-Z]{25}\b/g;

const bytesOf = (value: unknown): number => Buffer.byteLength(JSON.stringify(value) ?? "");
/** Not half of a character at the cut. */
const cut = (text: string, length: number): string =>
  text.length <= length ? text : `${text.slice(0, length).replace(/[\ud800-\udbff]$/, "")}…`;

const isResult = (item: AgentInputItem | undefined) => item?.type === "function_call_result";
/** Only behind the last result of a turn, so that no call is without its result, and never at the end. */
const isCut = (input: AgentInputItem[], n: number): boolean =>
  isResult(input[n - 1]) && input[n] !== undefined && !isResult(input[n]);

const textOf = (content: unknown): string => {
  if (typeof content === "string") return content;
  const parts = Array.isArray(content) ? content : [content];
  return parts.map((part) => (typeof part?.text === "string" ? part.text : "")).join("");
};

/** What the model reads of an item. Undefined for what is of no use later, as the model's own reasoning. */
function turnOf(item: AgentInputItem): { by: string; text: string } | undefined {
  if (item.type === "function_call") return { by: `call ${item.name}`, text: item.arguments };
  if (item.type === "function_call_result") {
    // All turns go into one fence, so the one around each result only costs tokens.
    const from = OUTSIDE.test(item.name) ? "outside" : "result";
    return { by: `${from} ${item.name}`, text: textOf(item.output).replace(FENCE, "$1") };
  }
  if (!("role" in item)) return undefined;
  if (item.role === "assistant") return { by: "assistant", text: textOf(item.content) };
  // The user wrote only the brief. What comes later in that role is from the harness, as `refusedText`.
  if (item.role === "user") return { by: "harness", text: textOf(item.content) };
  return undefined;
}

/** One message, because some local models refuse two in a row from the user. */
function append(brief: AgentInputItem, text: string): AgentInputItem {
  return "role" in brief && brief.role === "user"
    ? { ...brief, content: `${textOf(brief.content)}\n\n${text}` }
    : user(text);
}

/**
 * Keeps the requests of a run below the limit that the host gives: a summary replaces the older turns. The brief and
 * the newest turns stay as they are, so a call never loses its result. The marks of the run are with the host and only
 * ever rise, so they still cover what is replaced (C-04, C-19).
 */
export class Compactor {
  readonly #rules: RunParams["compaction"];
  readonly #ask: (request: ModelRequest) => Promise<ModelResponse>;
  #past: Compacted | undefined;
  #tokensPerByte = TOKENS_PER_BYTE;
  /** After a failure: the size from which to try again. */
  #notBefore = 0;

  constructor(
    rules: RunParams["compaction"],
    ask: (request: ModelRequest) => Promise<ModelResponse>,
    past?: Compacted,
  ) {
    this.#rules = rules;
    this.#ask = ask;
    this.#past = past;
  }

  get past(): Compacted | undefined {
    return this.#past;
  }

  /** The provider's count says how many bytes a token has for this model and language. */
  learn(request: ModelRequest, inputTokens: number): void {
    const { systemInstructions, input, tools } = request;
    const measured = inputTokens / bytesOf([systemInstructions, input, tools]);
    this.#tokensPerByte = Math.max(TOKENS_PER_BYTE, Math.min(measured, 1));
  }

  /** The request as it may go out. */
  async fit(request: ModelRequest): Promise<ModelRequest> {
    const { input } = request;
    if (typeof input === "string") return request;
    const now = this.#apply(request, input);
    const size = this.#tokens(now);
    if (!this.#rules || size < this.#rules.at_tokens || size < this.#notBefore) return now;
    const from = this.#past?.up_to ?? 1;
    const to = this.#cutOf(input, from, this.#rules.at_tokens);
    const gain = this.#tokens({
      ...now,
      systemInstructions: "",
      tools: [],
      input: input.slice(from, to),
    });
    if (gain < this.#rules.at_tokens * MIN_GAIN) return now;
    try {
      this.#past = await this.#summarize(request, this.#rules, input, from, to);
    } catch (error) {
      if (request.signal?.aborted) throw error;
      // There is still room, so the run goes on. When it cannot, its own call says why.
      this.#notBefore = size + this.#rules.at_tokens * MIN_GAIN;
      return now;
    }
    return this.#apply(request, input);
  }

  #tokens({ systemInstructions, input, tools }: ModelRequest): number {
    return bytesOf([systemInstructions, input, tools]) * this.#tokensPerByte;
  }

  #apply(request: ModelRequest, input: AgentInputItem[]): ModelRequest {
    const [brief, past] = [input[0], this.#past];
    if (!brief || !past) return request;
    const { summary, ids, up_to } = past;
    // The state of a paused run can be wrong. A part of a turn would not make sense to the model.
    if (!isCut(input, up_to)) throw new LoopError("STATE_INVALID");
    const missing = ids.filter((id) => !summary.includes(id));
    const limit = this.#rules?.at_tokens ?? Number.POSITIVE_INFINITY;
    const record_ids = missing.slice(-Math.ceil((limit * SHARE) / TOKENS_PER_ID));
    const left_out = missing.length - record_ids.length;
    const data = { summary, record_ids, ...(left_out > 0 && { ids_left_out: left_out }) };
    const text = `A summary of the earlier turns of this run:\n\n${fenceUntrusted("summary", data)}`;
    return { ...request, input: [append(brief, text), ...input.slice(up_to)] };
  }

  /** Where the newest turns begin that stay: as many as fit in their share, and at least one. */
  #cutOf(input: AgentInputItem[], from: number, limit: number): number {
    const cuts = input.map((_, n) => n).filter((n) => n > from && isCut(input, n));
    const room = (limit * SHARE) / this.#tokensPerByte;
    return cuts.find((n) => bytesOf(input.slice(n)) <= room) ?? cuts.at(-1) ?? from;
  }

  async #summarize(
    request: ModelRequest,
    { instructions, at_tokens }: NonNullable<RunParams["compaction"]>,
    input: AgentInputItem[],
    from: number,
    to: number,
  ): Promise<Compacted> {
    const turns = input.slice(from, to).flatMap((item) => turnOf(item) ?? []);
    const budget = Math.floor(at_tokens * SHARE);
    // The summary call has to fit too, so long texts are cut until it does.
    const room = at_tokens / this.#tokensPerByte;
    let length = room;
    const ask = () =>
      [
        fenceUntrusted("brief", cut(textOf((input[0] as { content?: unknown }).content), length)),
        this.#past ? fenceUntrusted("summary", this.#past.summary) : "",
        fenceUntrusted(
          "turns",
          turns.map(({ by, text }) => ({ by, text: cut(text, length) })),
        ),
        // Last, because small models follow best what stands behind the data.
        `Token budget for your summary: ${budget}`,
      ]
        .filter((part) => part !== "")
        .join("\n\n");
    let text = ask();
    while (Buffer.byteLength(text) + Buffer.byteLength(instructions) > room && length > 32) {
      length = Math.floor(length * 0.8);
      text = ask();
    }
    const { output } = await this.#ask({
      ...request,
      systemInstructions: instructions,
      input: [user(text)],
      modelSettings: {},
      tools: [],
      handoffs: [],
    });
    const answer = output
      .map((item) => ("role" in item && item.role === "assistant" ? textOf(item.content) : ""))
      .join("")
      .trim();
    if (answer === "") throw new LlmError("llm.bad_response", "there is no summary");
    const found = turns.flatMap((turn) => turn.text.match(RECORD_ID) ?? []);
    return {
      up_to: to,
      summary: cut(answer, Math.floor(budget / this.#tokensPerByte)),
      ids: [...new Set([...(this.#past?.ids ?? []), ...found])],
    };
  }
}
