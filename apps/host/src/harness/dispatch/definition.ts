import { DataClass, type RegistryObject } from "@hn/spec-schema";
import { VENDOR_PACK } from "../../registry/projector";
import { isOutputName, type OutputName } from "./answer";
import type { DispatchOptions } from "./types";

/** What an agent is, as the registry has it now (ADR-0044). */
export interface Definition {
  /** The content hash of the registry object. */
  readonly hash: string;
  readonly instructions: string;
  /**
   * The class of the prompt, which counts for the run's mark (C-04). Only a prompt that came with the product is known
   * to hold nothing private: an agent's body has no spec yet that could say more.
   */
  readonly dataClass: DataClass;
  /** What the main agent chooses by. Undefined when it is not fit for a list. */
  readonly description: string | undefined;
  /** Whether the vendor wrote it. Any other text is data for a model that did not get it as its prompt (C-29). */
  readonly isVendors: boolean;
  /** Whether the vendor or the user did. What a model wrote marks the run that reads it (C-19). */
  readonly isTrusted: boolean;
  /** The clearance that it asks for. */
  readonly dataClearance: DataClass | undefined;
  /** The spec of its last answer. Undefined for plain text, and "unknown" when it names one that does not exist. */
  readonly output: OutputName | "unknown" | undefined;
}

/** The limit of a description in the specs, in characters. */
const MAX_DESCRIPTION = 1024;

function toDefinition({ author, body, content_hash }: RegistryObject): Definition | undefined {
  const { prompt, description, dataClearance, outputSchema } = body;
  if (typeof prompt !== "string" || prompt === "") return undefined;
  const isVendors = author === "vendor";
  const isFit =
    typeof description === "string" && description !== "" && description.length <= MAX_DESCRIPTION;
  const known = isOutputName(outputSchema) ? outputSchema : "unknown";
  return {
    hash: content_hash,
    instructions: prompt,
    dataClass: isVendors ? "shareable" : "local_only",
    description: isFit ? description : undefined,
    isVendors,
    isTrusted: isVendors || author === "user",
    dataClearance: DataClass.safeParse(dataClearance).data,
    output: outputSchema === undefined ? undefined : known,
  };
}

/**
 * The definition of an agent. Undefined unless exactly one active object has that id: two packs can use the same one,
 * and a guess could give a run the prompt of the other (C-12).
 */
export function definitionOf(
  registry: DispatchOptions["registry"],
  agent: string,
): Definition | undefined {
  const [object, ...others] = registry.active("agent").filter(({ id }) => id === agent);
  return object && others.length === 0 ? toDefinition(object) : undefined;
}

/** Every agent that has a definition, by id. */
export function definitionsIn(registry: DispatchOptions["registry"]): [string, Definition][] {
  const objects = registry.active("agent");
  const ids = objects.map(({ id }) => id);
  return objects.flatMap((object): [string, Definition][] => {
    const isOne = ids.indexOf(object.id) === ids.lastIndexOf(object.id);
    const definition = isOne ? toDefinition(object) : undefined;
    return definition ? [[object.id, definition]] : [];
  });
}

/** A system prompt, such as L0, the text that every run gets first. Only the vendor's core pack can bring it (C-27). */
export function systemPromptOf(
  registry: DispatchOptions["registry"],
  name: "harness" | "compaction",
): string | undefined {
  const pack = registry.active("pack").find((o) => o.author === "vendor" && o.id === VENDOR_PACK);
  const system: unknown = pack?.body.system;
  const texts: { name?: unknown; prompt?: unknown }[] = Array.isArray(system) ? system : [];
  const prompt = texts.find((text) => text?.name === name)?.prompt;
  return typeof prompt === "string" && prompt !== "" ? prompt : undefined;
}
