/**
 * hostd module `cli`: hostd itself and `hn`. Owning workstream: WS02. Constraints: C-06, C-19, C-24, C-26.
 * `hn replay` opens the node itself, so hostd must be stopped. `hn setup` does it when no hostd runs. The others talk to the
 * running hostd.
 * Architecture: docs/architecture/01-trust-zones-and-processes.md (see CONSTRAINTS.md for rules).
 */
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { createLogger } from "@hn/log";
import { Ulid } from "@hn/spec-schema";
import type { Dial } from "../egress/index";
import { LaunchError, launch, programsOf, runEngined } from "../launcher/index";
import { listenLocal } from "../transport/index";
import type { StartMarks } from "../update/index";
import { addAgent, agents, removeAgent } from "./agents";
import {
  answer,
  approvals,
  ask,
  changeMemory,
  decide,
  memory,
  printable,
  questions,
  status,
  stopHost,
  type Terminal,
} from "./client";
import { conversations, deleteConversation, showConversation } from "./conversations";
import { HOST_VERSION, localHandler } from "./local";
import { CliError, codeOf, type LogOptions, type NodeOptions, openLog, openNode } from "./node";
import { openPrompt, type Prompt } from "./prompt";
import { addRule, parseRule, removeRule, rules } from "./rules";
import { isKeyPlace, isPort, readSettings, type Settings } from "./settings";
import { setup } from "./setup";

export interface Io {
  env: Readonly<Record<string, string | undefined>>;
  /** Each gets one line, without its end. */
  out: (line: string) => void;
  err: (line: string) => void;
  /** Aborted when the user or the service manager stops the process. */
  stop: AbortSignal;
  /** Tells the starter how this version does (ADR-0054). Only when it was installed. */
  marks?: Pick<StartMarks, "serves" | "ends">;
  /** For tests. */
  launch?: NodeOptions["launch"];
  prompt?: Prompt;
  dialRemote?: Dial;
  isBuilt?: boolean;
  isContainer?: boolean;
}

/** The files that Docker and Podman put into every container. */
const CONTAINER_MARKS = ["/.dockerenv", "/run/.containerenv"];

const TICK_MS = 30_000;
/** EX_CONFIG of sysexits.h. A service manager must not start hostd again after it (ADR-0054). */
const BAD_SETTING = 78;
/** What only a change by the user can mend: a setting, or the choice of the data directory. */
const SETTING_CODES: ReadonlySet<string | undefined> = new Set([
  "cli.bad_setting",
  "launcher.program_variable",
  "transport.unsafe_directory",
  "transport.visible_to_children",
  "transport.path_too_long",
]);
const USAGE = `usage: hn ask <text>            ask the main agent of the running hostd
       hn ask --continue <text> go on with the last conversation; without it each question starts fresh
       hn conversations         list your conversations, the latest first
       hn conversations show <id>
                                show the questions and answers of one
       hn conversations delete <id>
                                delete one, after a question
       hn approvals             list the calls that wait for your approval
       hn approve <id>          allow one of them; its run goes on
       hn reject <id>           refuse one of them; its run goes on without it
       hn questions             list the questions that agents ask you
       hn answer <id> <text>    answer one of them, or give the number of a choice; its run goes on
       hn memory                list the notes of the agents
       hn memory promote <id>   let the agents use a candidate
       hn memory discard <id>   delete a note
       hn rules                 list the permission rules
       hn rules add <id> <ask|deny> [tool ...] [--risk <class,...>]
                                make tools ask you first, or refuse them; replaces your rule <id>
       hn rules remove <id>     remove one of your rules
       hn agents                list the agents
       hn agents add <file>     add your own agent, or replace it, from a file of registry JSON
       hn agents remove <id>    remove one of your agents
       hn status                show whether hostd runs, its models, and whether agents can start
       hn stop                  stop the running hostd, and with it what its agents do
       hn setup                 choose the models and store the key of a provider
       hn replay                rebuild the state from the event log and print its hash
       hn                       run hostd until it is stopped`;

/** The settings file, and over it the variables. */
function settingsOf({ env }: Io, dataDir: string): Settings {
  const settings = readSettings(dataDir);
  if (env.HN_LLAMA_PORT) {
    const port = Number(env.HN_LLAMA_PORT);
    if (!isPort(port)) throw new CliError("cli.bad_setting", "HN_LLAMA_PORT is not a port");
    settings.llamaServerPort = port;
  }
  if (env.HN_NODE_KEY_PLACE) {
    const place = env.HN_NODE_KEY_PLACE;
    if (!isKeyPlace(place)) {
      throw new CliError("cli.bad_setting", "HN_NODE_KEY_PLACE is not keychain or file");
    }
    settings.nodeKeyPlace = place;
  }
  return settings;
}

const dataDirOf = ({ env }: Io) => resolve(env.HN_DATA_DIR || join(homedir(), ".homenode"));

/** Exported for tests. */
export function optionsOf(io: Io): NodeOptions {
  const { env, err } = io;
  const dataDir = dataDirOf(io);
  const { jail, agentd, engined } = programsOf(env, io.isBuilt);
  const cgroup = env.HN_CGROUP;
  const place = { jail, dataDir, ...(cgroup && { cgroup }) };
  const { llamaServerPort, nodeKeyPlace } = settingsOf(io, dataDir);
  const start = io.launch ?? (() => launch({ kind: "agentd", exe: agentd, ...place }));
  /** A client gets only the code. This names what is missing on the machine. */
  const explained = async <T>(work: Promise<T>): Promise<T> => {
    try {
      return await work;
    } catch (error) {
      if (error instanceof LaunchError && error.jailReason) err(printable(error.jailReason));
      throw error;
    }
  };
  return {
    dataDir,
    log: createLogger({ sink: err, now: Date.now }),
    // Weaker than the keychain, so only on request (ADR-0037).
    ...(nodeKeyPlace === "file" && { keys: { newKey: "file" } }),
    ...(llamaServerPort !== undefined && { llamaServerPort }),
    ...(env.HN_LLAMA_PORT && { isPortFixed: true }),
    ...(io.dialRemote && { dialRemote: io.dialRemote }),
    launch: () => explained(start()),
    solve: (request, signal) => explained(runEngined({ exe: engined, signal, ...place }, request)),
  };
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

// Questions go where errors go, so that they show when the output goes to a file.
const promptOf = (io: Io) =>
  io.prompt ??
  openPrompt({ input: process.stdin, output: { write: (text) => process.stderr.write(text) } });

/** Only the word yes is a yes. No answer is a no. */
async function confirm(io: Io, question: string): Promise<boolean> {
  const prompt = promptOf(io);
  try {
    const answer = await prompt.ask(`${question} [y/N]`);
    return /^y(?:es)?$/i.test(answer?.trim() ?? "");
  } finally {
    prompt.close();
  }
}

/** Undefined when the lines come from a pipe: hostd is told that the user typed the answer (C-19). */
async function readLine(io: Io, question: string): Promise<string | undefined> {
  if (!(io.prompt?.isTerminal ?? process.stdin.isTTY) || io.stop.aborted) return undefined;
  const prompt = promptOf(io);
  const close = () => prompt.close();
  io.stop.addEventListener("abort", close, { once: true });
  try {
    return await prompt.ask(question);
  } finally {
    io.stop.removeEventListener("abort", close);
    prompt.close();
  }
}

function runSetup(io: Io): Promise<number> {
  const { out, err, stop, dialRemote } = io;
  const { dataDir, log, keys, llamaServerPort } = optionsOf(io);
  return setup({
    dataDir,
    log,
    ...(keys && { keys }),
    defaultPort: llamaServerPort ?? 8080,
    hasPortVariable: Boolean(io.env.HN_LLAMA_PORT),
    prompt: promptOf(io),
    out,
    err,
    stop,
    ...(dialRemote && { dialRemote }),
  });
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
    // Again while it cannot be stored, for example on a full disk. Else the starter would leave this version.
    io.marks?.serves(dataDir);
    timer = setInterval(() => {
      io.marks?.serves(dataDir);
      void node.tick();
    }, TICK_MS);
    await node.tick();
    void node.resumeDecided();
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

/** The only argument, when it is an id. There is no word for all of them (C-13). */
function onlyId(args: readonly string[]): string | undefined {
  const { data } = Ulid.safeParse(args[0]?.toUpperCase());
  return args.length === 1 ? data : undefined;
}

/** A command that talks to the running hostd. Undefined when it is none, or its arguments are wrong. */
function clientCommand([command, ...rest]: readonly string[], io: Io) {
  const terminal: Terminal = {
    ...io,
    dataDir: dataDirOf(io),
    isContainer: io.isContainer ?? CONTAINER_MARKS.some((file) => existsSync(file)),
    readLine: (question) => readLine(io, question),
  };
  const text = rest.join(" ").trim();
  const id = onlyId(rest);
  if (command === "ask" && rest[0] === "--continue") {
    const question = rest.slice(1).join(" ").trim();
    return question === "" ? undefined : ask(question, terminal, { goesOn: true });
  }
  if (command === "ask" && text !== "") return ask(text, terminal);
  if (command === "approve" && id) return decide(id, "approved", terminal);
  if (command === "reject" && id) return decide(id, "rejected", terminal);
  if (command === "answer") {
    const [question] = rest;
    const id = question && onlyId([question]);
    const words = rest.slice(1).join(" ").trim();
    return id && words !== "" ? answer(id, words, terminal) : undefined;
  }
  if (command === "memory" && (rest[0] === "promote" || rest[0] === "discard")) {
    const note = onlyId(rest.slice(1));
    return note && changeMemory(note, rest[0], terminal);
  }
  const change = { ...terminal, confirm: (question: string) => confirm(io, question) };
  if (command === "conversations" && rest.length > 0) {
    const conversation = onlyId(rest.slice(1));
    if (!conversation) return undefined;
    if (rest[0] === "show") return showConversation(conversation, terminal);
    return rest[0] === "delete" ? deleteConversation(conversation, change) : undefined;
  }
  if (command === "agents" && rest.length === 2 && rest[1]) {
    if (rest[0] === "add") return addAgent(rest[1], change);
    return rest[0] === "remove" ? removeAgent(rest[1], change) : undefined;
  }
  if (command === "rules" && rest.length > 0) {
    const [action, name, ...more] = rest;
    if (action === "remove" && name && more.length === 0) return removeRule(name, change);
    const rule = action === "add" && name ? parseRule(name, more) : undefined;
    return rule && addRule(rule, change);
  }
  if (rest.length > 0) return undefined;
  if (command === "agents") return agents(terminal);
  if (command === "rules") return rules(terminal);
  if (command === "conversations") return conversations(terminal);
  if (command === "approvals") return approvals(terminal);
  if (command === "questions") return questions(terminal);
  if (command === "memory") return memory(terminal);
  if (command === "stop") return stopHost(terminal);
  return command === "status" ? status(terminal) : undefined;
}

/** Runs one command and returns the exit code: 2 for a wrong command line, 78 for a wrong setting, 1 for the rest. */
export async function runCli(args: readonly string[], io: Io): Promise<number> {
  try {
    if (args.length === 0) {
      const code = await serve(io);
      io.marks?.ends(dataDirOf(io), undefined, false);
      return code;
    }
    if (args[0] === "replay" && args.length === 1) return await replay(io);
    if (args[0] === "setup" && args.length === 1) return await runSetup(io);
    const code = await clientCommand(args, io);
    if (typeof code === "number") return code;
  } catch (error) {
    // The messages of our own errors hold no content. Any other can (C-26).
    const code = codeOf(error);
    io.err(error instanceof Error && code ? error.message : "internal error");
    const isSetting = SETTING_CODES.has(code);
    if (args.length === 0) io.marks?.ends(dataDirOf(io), code ?? "host.internal", isSetting);
    return isSetting ? BAD_SETTING : 1;
  }
  io.err(USAGE);
  return 2;
}
