import type { RunParams } from "../loop/types";
import { fenceUntrusted } from "./fence";

type Layers = Pick<RunParams, "harness" | "home" | "instructions" | "notes">;

/** Notes are data under a title, never instructions (C-19, C-29). */
const notes = (title: string, source: string, layer: Layers["home"]) =>
  layer && `# ${title}\n\n${fenceUntrusted(source, layer)}`;

/**
 * What stands before the brief, always in this order: L0 the harness prompt, L1 HOME.md, L2 the agent's prompt and its
 * MEMORY.md. The brief (L3) and the session (L4) follow as messages. The host has left out what the run may not see
 * (C-04).
 */
export const systemTextOf = ({ harness, home, instructions, notes: own }: Layers): string =>
  [harness, notes("HOME.md", "home", home), instructions, notes("MEMORY.md", "memory", own)]
    .filter((part) => part !== undefined)
    .join("\n\n");
