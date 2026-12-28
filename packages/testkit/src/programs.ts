/** Starts real programs for tests of packages that may not start one themselves (C-06). */
import { spawn } from "node:child_process";
import type { Duplex } from "node:stream";

/**
 * A program that serves descriptor 4, such as agentd from its source, without a jail and in the shape of a launched
 * child. Its environment holds only HN_DEV_UNJAILED=1. Needs a runtime that runs `main` as it is.
 */
export async function launchUnjailed(main: string) {
  const env = { HN_DEV_UNJAILED: "1" };
  // Only an overlapped pipe can be read and written at the same time.
  const pipe = process.platform === "win32" ? "overlapped" : "pipe";
  const stdio = ["ignore", "ignore", "ignore", "ignore", pipe] as const;
  const child = spawn(process.execPath, [main], { cwd: "/", env, stdio: [...stdio] });
  const exited = new Promise<void>((resolve) => child.on("close", () => resolve()));
  const stop = async () => {
    child.kill("SIGKILL");
    await exited;
  };
  return { socket: child.stdio[4] as Duplex, stop, exited };
}

/** Runs a program to its end without blocking this process, which may have to answer it meanwhile. */
export async function runProgram(
  file: string,
  args: readonly string[],
  options: { cwd?: string; env?: Record<string, string> } = {},
): Promise<{ code: number | null; out: string; err: string }> {
  const child = spawn(file, args, { ...options, stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  let err = "";
  child.stdout.on("data", (chunk) => {
    out += String(chunk);
  });
  child.stderr.on("data", (chunk) => {
    err += String(chunk);
  });
  const code = await new Promise<number | null>((resolve, reject) => {
    child.on("error", reject);
    child.on("close", resolve);
  });
  return { code, out, err };
}
