// The public command list. CONSTRAINTS.md may cite any of these as `repo-guard <name>`.
export const COMMAND_NAMES = [
  "names",
  "agents-sync",
  "constraints",
  "generated",
  "sensitive-paths",
  "codeowners",
  "host-deps",
  "fixture-refs",
  "adr-index",
  "prompt-guard",
  "pii-scan",
  "all",
] as const;

export type CommandName = (typeof COMMAND_NAMES)[number];

export function isCommand(s: string): s is CommandName {
  return (COMMAND_NAMES as readonly string[]).includes(s);
}
