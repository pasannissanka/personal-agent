import type { DataClass } from "@hn/spec-schema";
import { VENDOR_PACK } from "../../registry/projector";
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
  const prompt = object?.body.prompt;
  if (!object || others.length > 0 || typeof prompt !== "string" || prompt === "") return undefined;
  const dataClass = object.author === "vendor" ? "shareable" : "local_only";
  return { hash: object.content_hash, instructions: prompt, dataClass };
}

/** L0: the text about the harness that every run gets first. Only the vendor's core pack can bring it (C-27). */
export function harnessPromptOf(registry: DispatchOptions["registry"]): string | undefined {
  const pack = registry.active("pack").find((o) => o.author === "vendor" && o.id === VENDOR_PACK);
  const system: unknown = pack?.body.system;
  const texts: { name?: unknown; prompt?: unknown }[] = Array.isArray(system) ? system : [];
  const prompt = texts.find((text) => text?.name === "harness")?.prompt;
  return typeof prompt === "string" && prompt !== "" ? prompt : undefined;
}
