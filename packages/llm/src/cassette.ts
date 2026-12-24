import { createHash } from "node:crypto";
import { type ModelRequest, type ModelResponse, protocol } from "@openai/agents-core";
import { z } from "zod";
import { LlmError } from "./errors";
import type { Target } from "./routing";

const Hash = z.string().regex(/^[0-9a-f]{64}$/);
const Tokens = z.number().int().min(0);

/**
 * A recorded response. `key` = sha256 of prompt hash, tool schema hash, model ID and normalised messages (ADR-0026).
 * Extra top-level fields are allowed: the eval runner adds its suite and case.
 */
export const Cassette = z.looseObject({
  key: Hash,
  promptHash: Hash,
  toolSchemaHash: Hash,
  modelId: z.string(),
  tier: z.enum(["local", "small", "large"]),
  /** What was hashed, so that a diff shows what changed. */
  request: z.strictObject({
    instructions: z.string(),
    /** The tools and how they may answer: definitions, handoffs, tool choice and output type. */
    tools: z.unknown(),
    messages: z.array(z.unknown()),
  }),
  response: z.strictObject({
    output: z.array(protocol.OutputModelItem),
    usage: z.strictObject({ inputTokens: Tokens, outputTokens: Tokens }),
  }),
  recordedAt: z.string(),
  synthetic: z.literal(true).optional(),
});
export type Cassette = z.infer<typeof Cassette>;

/** JSON with sorted object keys, so that equal values give equal text. */
export function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, part: unknown) =>
    part !== null && typeof part === "object" && !Array.isArray(part)
      ? Object.fromEntries(Object.entries(part).sort(([a], [b]) => (a < b ? -1 : 1)))
      : part,
  );
}

const sha256 = (value: unknown) => createHash("sha256").update(canonical(value)).digest("hex");

/** Drops what a provider makes up per response from a message and its content parts, never from tool data. */
function normalizeItem(item: object): object {
  const {
    id: _id,
    status: _status,
    providerData: _data,
    ...rest
  } = item as Record<string, unknown>;
  if (!("type" in rest) && "role" in rest) rest.type = "message";
  if (rest.type === "message" && Array.isArray(rest.content))
    rest.content = rest.content.map(({ providerData: _part, ...part }) => part);
  return rest;
}

export function recordedRequest(request: ModelRequest): Cassette["request"] {
  const { systemInstructions, input, tools, handoffs, outputType, modelSettings } = request;
  const items = typeof input === "string" ? [{ role: "user", content: input }] : input;
  const recorded = {
    instructions: systemInstructions ?? "",
    tools: { tools, handoffs, outputType, toolChoice: modelSettings.toolChoice ?? null },
    messages: items.map(normalizeItem),
  };
  // As it reads back from a file: no undefined fields, sorted keys.
  return JSON.parse(canonical(recorded)) as Cassette["request"];
}

export function hashesOf({ instructions, tools, messages }: Cassette["request"], modelId: string) {
  const promptHash = sha256(instructions);
  const toolSchemaHash = sha256(tools);
  return {
    key: sha256([promptHash, toolSchemaHash, modelId, messages]),
    promptHash,
    toolSchemaHash,
  };
}

/** Makes the cassette of one call. Provider data, response ids and settings other than tool choice are left out. */
export function cassetteFor(
  { tier, modelId }: Target,
  request: ModelRequest,
  { output, usage }: Pick<ModelResponse, "output" | "usage">,
  recordedAt: string,
): Cassette {
  const recorded = recordedRequest(request);
  return parseCassette({
    ...hashesOf(recorded, modelId),
    modelId,
    tier,
    request: recorded,
    response: {
      // The SDK's item type needs a status on a message, so it stays here.
      output: output.map((item) => ({ ...normalizeItem(item), ...pickStatus(item) })),
      usage: { inputTokens: usage.inputTokens, outputTokens: usage.outputTokens },
    },
    recordedAt,
  });
}

const pickStatus = (item: object) => ("status" in item ? { status: item.status } : {});

export function parseCassette(value: unknown): Cassette {
  const parsed = Cassette.safeParse(value);
  if (!parsed.success) throw new LlmError("llm.cassette_invalid", "a cassette has a bad shape");
  const { key, promptHash, toolSchemaHash, modelId, request } = parsed.data;
  if (canonical({ key, promptHash, toolSchemaHash }) !== canonical(hashesOf(request, modelId)))
    throw new LlmError(
      "llm.cassette_invalid",
      `cassette ${key} was edited: its key does not match`,
    );
  return parsed.data;
}
