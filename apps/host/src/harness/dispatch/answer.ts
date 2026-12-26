/** The last answer of an agent that has an `outputSchema` (ADR-0049). */
import type { IpcAgentRequest, OUTPUT_SPECS } from "@hn/spec-schema";
import proposalSchema from "@hn/specs/proposal.schema.json";
import turnResultSchema from "@hn/specs/turn-result.schema.json";
import { validateOutput } from "@hn/validate";

export type OutputName = keyof typeof OUTPUT_SPECS;
type Finish = Extract<IpcAgentRequest, { method: "run.finish" }>["params"];
type Json = Record<string, unknown>;

/** The frame of an answer, in bytes. Checked first, because the check reads all of it. */
export const MAX_ANSWER_BYTES = 256 * 1024;
/** More would not help a small model. */
const MAX_ERRORS = 20;
const MAX_PATH = 200;

/** A generated schema as a model gets it: none of our `x-hn-` marks, and no name of ours (C-18). */
export function forModel(generated: { $schema: string; $id: string }): Json {
  const { $schema: _, $id: __, ...schema } = generated;
  const text = JSON.stringify(schema, (key, value) =>
    key.startsWith("x-hn-") ? undefined : value,
  );
  return JSON.parse(text) as Json;
}

const SCHEMAS: Record<OutputName, Json> = {
  "core.Proposal": forModel(proposalSchema),
  "core.TurnResult": forModel(turnResultSchema),
};
export const outputSchemaOf = (name: OutputName): Json => SCHEMAS[name];
export const isOutputName = (name: unknown): name is OutputName =>
  typeof name === "string" && Object.hasOwn(SCHEMAS, name);

/** Plain text is a TurnResult without ids, so that a small model need not write JSON to say something (ADR-0049). */
const asTurnResult = (name: OutputName, { summary }: Finish): Json | undefined =>
  name === "core.TurnResult" && summary ? { text: summary, based_on: [] } : undefined;

export type Checked =
  | { ok: true; answer: Json }
  /** What is wrong and where. It can hold words of the answer, so it goes only to the run itself (C-26). */
  | { ok: false; errors: { code: string; path: string }[] };

/** Whether the answer has the form that it should have. That says nothing about what is in it: a model wrote it (C-19). */
export function checkAnswer(name: OutputName, finish: Finish, bytes: number): Checked {
  const wrong = (code: string): Checked => ({ ok: false, errors: [{ code, path: "" }] });
  if (bytes > MAX_ANSWER_BYTES) return wrong("too_large");
  const { proposal = asTurnResult(name, finish) } = finish;
  if (!proposal) return wrong("not_a_json_object");
  const result = validateOutput(name, proposal);
  if (result.ok) return { ok: true, answer: result.value as Json };
  const errors = result.issues
    .slice(0, MAX_ERRORS)
    .map(({ code, path }) => ({ code, path: path.join(".").slice(0, MAX_PATH) }));
  return { ok: false, errors };
}
