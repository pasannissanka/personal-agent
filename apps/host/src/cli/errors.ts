import type { LogCode } from "@hn/log";

type CliErrorCode =
  | "cli.node_in_use"
  | "cli.no_routing"
  | "cli.no_agent"
  | "cli.busy"
  | "cli.not_found"
  | "cli.not_pending"
  | "cli.stopping"
  | "cli.no_node"
  | "cli.bad_setting";

/** Messages are for the owner's terminal and hold nothing from a run (C-26). */
export class CliError extends Error {
  override readonly name = "CliError";
  readonly code: CliErrorCode;

  constructor(code: CliErrorCode, detail: string) {
    super(`${code}: ${detail}`);
    this.code = code;
  }
}

/** The code of one of our typed errors, such as `store.closed`, and not of a system error, such as `EACCES`. */
export function codeOf(error: unknown): LogCode | undefined {
  const code = error instanceof Error && "code" in error ? error.code : undefined;
  return typeof code === "string" && /^[a-z]+\.[a-z_]+$/.test(code) ? (code as LogCode) : undefined;
}
