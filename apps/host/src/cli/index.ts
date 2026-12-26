/**
 * hostd module `cli`: `hn ask`, `hn replay`, and hostd itself. Owning workstream: WS02. Constraints: C-06, C-19, C-24, C-26.
 * hostd serves local clients, but `hn` is not one yet: each command opens the node, works and closes it.
 * Architecture: docs/architecture/01-trust-zones-and-processes.md (see CONSTRAINTS.md for rules).
 */
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createLogger } from "@hn/log";
import { LaunchError, launch } from "../launcher/index";
import { listenLocal } from "../transport/index";
import { HOST_VERSION, localHandler } from "./local";
import { CliError, codeOf, type LogOptions, type NodeOptions, openLog, openNode } from "./node";

export interface Io {
  env: Readonly<Record<string, string | undefined>>;
  /** Each gets one line, without its end. */
  out: (line: string) => void;
  err: (line: string) => void;
  /** Aborted when the user or the service manager stops the process. */
  stop: AbortSignal;
  /** For tests. */
  launch?: NodeOptions["launch"];
}

const TICK_MS = 30_000;
const USAGE = `usage: hn ask <text>   ask the main agent
       hn replay       rebuild the state from the event log and print its hash
       hn              run hostd until it is stopped`;

/** A model wrote the text. A terminal acts on control characters, and overrides of the direction hide what it says. */
const printable = (text: string) =>
  text.replace(/(?![\n\t])[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu, "");

function portOf(text: string | undefined): number | undefined {
  if (!text) return undefined;
  const port = Number(text);
  if (Number.isInteger(port) && port > 0 && port < 65536) return port;
  throw new CliError("cli.bad_setting", "HN_LLAMA_PORT is not a port");
}

function optionsOf({ env, err, launch: given }: Io): NodeOptions {
  const dataDir = resolve(env.HN_DATA_DIR || join(homedir(), ".homenode"));
  const beside = (name: string) => join(dirname(process.execPath), name);
  const jail = env.HN_JAIL_BIN || beside("hn-jail");
  const exe = env.HN_AGENTD_BIN || beside("agentd");
  const cgroup = env.HN_CGROUP;
  const llamaServerPort = portOf(env.HN_LLAMA_PORT);
  return {
    dataDir,
    log: createLogger({ sink: err, now: Date.now }),
    // Weaker than the keychain, so only on request (ADR-0037).
    ...(env.HN_NODE_KEY_PLACE === "file" && { keys: { newKey: "file" } }),
    ...(llamaServerPort !== undefined && { llamaServerPort }),
    launch:
      given ?? (() => launch({ kind: "agentd", jail, exe, dataDir, ...(cgroup && { cgroup }) })),
  };
}

async function ask(text: string, io: Io): Promise<number> {
  const node = await openNode(optionsOf(io));
  // The close below reports a failure.
  const stop = () => void node.close().catch(() => {});
  io.stop.addEventListener("abort", stop, { once: true });
  if (io.stop.aborted) stop();
  try {
    const answer = await node.ask(text, { typed: true });
    if (answer.outcome === "completed") {
      io.out(printable(answer.text));
      return 0;
    }
    io.err(
      answer.outcome === "paused"
        ? "The run waits for an approval, which hn cannot give yet."
        : `The run failed: ${printable("code" in answer ? answer.code : answer.outcome)}`,
    );
    return 1;
  } finally {
    io.stop.removeEventListener("abort", stop);
    await node.close();
  }
}

async function replay(io: Io): Promise<number> {
  const options: LogOptions = optionsOf(io);
  if (!existsSync(join(options.dataDir, "node.db"))) {
    throw new CliError("cli.no_node", "the data directory has no database");
  }
  const { log, close } = await openLog(options);
  try {
    const before = log.stateHash();
    const after = log.replay();
    if (before !== after) io.err("The state had differed from the log. It is rebuilt now.");
    io.out(after);
    return 0;
  } finally {
    close();
  }
}

async function serve(io: Io): Promise<number> {
  const options = optionsOf(io);
  const node = await openNode(options);
  const byClient = new AbortController();
  const stop = AbortSignal.any([io.stop, byClient.signal]);
  const { dataDir, log } = options;
  const handle = localHandler(node, stop, () => byClient.abort());
  let endpoint: Awaited<ReturnType<typeof listenLocal>> | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  try {
    endpoint = await listenLocal({ dataDir, hostVersion: HOST_VERSION, log, handle });
    // Nothing sets a schedule yet, so there is no job either. No timer for a slot: it would be late after a sleep.
    timer = setInterval(() => void node.tick(), TICK_MS);
    await node.tick();
    if (!stop.aborted) {
      await new Promise((done) => stop.addEventListener("abort", done, { once: true }));
    }
    return 0;
  } finally {
    clearInterval(timer);
    // First, because closing the node gives up the lock, and the next hostd puts its own files there.
    endpoint?.stopListening();
    try {
      await node.close();
    } finally {
      // Last, so that a client hears how its run ended.
      await endpoint?.close();
    }
  }
}

/** Runs one command and returns the exit code. */
export async function runCli(args: readonly string[], io: Io): Promise<number> {
  const [command, ...rest] = args;
  const text = rest.join(" ").trim();
  try {
    if (command === undefined) return await serve(io);
    if (command === "ask" && text !== "") return await ask(text, io);
    if (command === "replay" && rest.length === 0) return await replay(io);
  } catch (error) {
    // The messages of our own errors hold no content. Any other can (C-26).
    io.err(error instanceof Error && codeOf(error) ? error.message : "internal error");
    if (error instanceof LaunchError && error.jailReason) io.err(printable(error.jailReason));
    return 1;
  }
  io.err(USAGE);
  return 2;
}
