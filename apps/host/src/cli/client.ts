/** The commands of `hn` that are local clients of the running hostd (ADR-0046). They never open the node themselves. */
import {
  connectLocal,
  type LocalConnection,
  type LocalResult,
  type Notice,
  TransportError,
} from "../transport/index";
import { budgetLines } from "./budget";
import { isShownProposal, proposalLines } from "./proposal-view";

export interface Terminal {
  dataDir: string;
  /** Each gets one line, without its end. */
  out: (line: string) => void;
  err: (line: string) => void;
  /** Aborted when the user stops `hn`. */
  stop: AbortSignal;
}

type RunEnded = Extract<Notice, { method: "run.ended" }>;
type Ended = RunEnded | Extract<Notice, { method: "run.paused" }>;
type Progress = Extract<Notice, { method: "run.progress" }>["params"];
type Refusal = Extract<LocalResult, { status: "refused" }>;
type Approval = Extract<LocalResult, { status: "approvals" }>["items"][number];
type Note = Extract<LocalResult, { status: "memory" }>["items"][number];

/** What the contract has room for. hostd would close the connection without saying why. */
const MAX_TEXT = 65_536;
const HOW_TO_START =
  "No hostd runs on this data directory; start it with `hn` in another terminal.";

/** A model wrote the text. A terminal acts on control characters, and overrides of the direction hide what it says. */
export const printable = (text: string) =>
  text.replace(/(?![\n\t])[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu, "");

/**
 * For what the user decides about: a character that a terminal acts on or does not show is written as its code, so that
 * the user sees that it is there.
 */
export const visible = (text: string) =>
  text.replace(
    /(?![\n ])[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\p{Zs}\u2800]/gu,
    (char) =>
      Array.from(
        { length: char.length },
        (_, at) => `\\u${char.charCodeAt(at).toString(16).padStart(4, "0")}`,
      ).join(""),
  );

const isNotRunning = (error: unknown) =>
  error instanceof TransportError && error.code === "transport.not_running";

function whyRefused({ code, detail }: Refusal): string {
  switch (code) {
    case "busy":
      return "hostd works on another question. Try again when it is done; `hn approvals` shows whether it waits for you.";
    case "no_routing":
      return "There is no active model-routing.json in the data directory.";
    case "agents_unavailable":
      return `No agent can start here: ${detail ?? code}. The output of hostd can say more.`;
    case "not_found":
      return "There is no such approval. `hn approvals` lists what waits.";
    case "not_pending":
      return "That call is decided already, or its run has ended.";
    case "stopping":
      return "hostd is stopping.";
    default:
      return `hostd refused: ${code}`;
  }
}

function report({ params: { end } }: RunEnded, { out, err }: Terminal): number {
  if (end.outcome === "completed") {
    out(printable(end.text ?? ""));
    return 0;
  }
  err(
    end.outcome === "cancelled"
      ? "The run was cancelled."
      : `The run failed: ${printable(end.code)}`,
  );
  return 1;
}

async function connect(terminal: Terminal, onEvent?: (notice: Notice) => void) {
  try {
    return await connectLocal({ dataDir: terminal.dataDir, ...(onEvent && { onEvent }) });
  } catch (error) {
    if (isNotRunning(error)) terminal.err(`transport.not_running: ${HOW_TO_START}`);
    else throw error;
    return undefined;
  }
}

const UNEXPECTED = "hostd gave an unexpected answer.";

/** For an answer that is not the one that was asked for. */
export function reject(answer: LocalResult, { err }: Terminal): 1 {
  err(answer.status === "refused" ? whyRefused(answer) : UNEXPECTED);
  return 1;
}

/** Runs `body` with a connection, if hostd runs. */
export async function withHost(
  terminal: Terminal,
  body: (connection: LocalConnection) => Promise<number>,
  onEvent?: (notice: Notice) => void,
): Promise<number> {
  const connection = await connect(terminal, onEvent);
  if (!connection) return 1;
  try {
    return await body(connection);
  } finally {
    connection.close();
  }
}

/** Starts a run, or lets one go on, and shows what comes of it. */
async function follow(
  terminal: Terminal,
  start: (connection: LocalConnection) => Promise<LocalResult>,
): Promise<number> {
  const { err, stop } = terminal;
  let last = "";
  const showStep = ({ agent, step }: Progress) => {
    const line = `${agent}: ${step.kind === "tool" ? `uses ${step.tool}` : "thinking"}`;
    if (line !== last) err(line);
    last = line;
  };
  // This connection starts one thing, so every event is about its run.
  const over = Promise.withResolvers<Ended>();
  const onEvent = (event: Notice) => {
    if (event.method === "run.progress") showStep(event.params);
    // hostd sends no `run.asked` until WS02-P4-04 builds questions.
    else if (event.method !== "run.asked") over.resolve(event);
  };
  return withHost(
    terminal,
    async (connection) => {
      const answer = await start(connection);
      if (answer.status !== "started") return reject(answer, terminal);
      const { run_id } = answer;
      // A run goes on without its client. When it is over already, its end is on the way.
      const cancel = () => void connection.request("run.cancel", { run_id }).catch(() => {});
      stop.addEventListener("abort", cancel, { once: true });
      if (stop.aborted) cancel();
      try {
        const event = await Promise.race([over.promise, connection.closed]);
        if (event?.method === "run.paused") return await showPause(connection, event, terminal);
        if (event?.method === "run.ended") return report(event, terminal);
        err("hostd closed the connection before the run was over.");
        return 1;
      } finally {
        stop.removeEventListener("abort", cancel);
      }
    },
    onEvent,
  );
}

/** Asks for the words that the user typed as arguments. Nothing else may come here: hostd trusts them (C-19). */
export async function ask(typed: string, terminal: Terminal): Promise<number> {
  if (typed.length > MAX_TEXT) {
    terminal.err(`The question is too long: more than ${MAX_TEXT} characters.`);
    return 1;
  }
  return follow(terminal, ({ request }) => request("ask", { text: typed, typed: true }));
}

/** Decides one call. There is no way to decide more than one (C-13). */
export const decide = (id: string, decision: "approved" | "rejected", terminal: Terminal) =>
  follow(terminal, async ({ request }) => {
    const answer = await request("approval.decide", { approval_id: id, decision });
    if (answer.status === "refused" && answer.code === "agents_unavailable") {
      terminal.err("Your decision is kept. Give it again to try again, or restart hostd.");
    }
    return answer;
  });

/** Reads every page of a list. Gives the refusal when there is one. */
export async function all<T extends { id: string; ref?: string }>(
  read: (from: { after?: string }) => Promise<LocalResult | { items: readonly T[]; more: boolean }>,
): Promise<T[] | LocalResult> {
  const items: T[] = [];
  for (;;) {
    const last = items.at(-1);
    const after = last?.ref ?? last?.id;
    const page = await read(after === undefined ? {} : { after });
    if (!("items" in page)) return page;
    items.push(...(page.items as readonly T[]));
    if (!page.more || page.items.length === 0) return items;
  }
}

const allApprovals = ({ request }: LocalConnection) =>
  all<Approval>((from) => request("approval.list", from));

const showApproval = ({ id, tool, agent, risk, reason, args }: Approval) =>
  visible(
    [
      id,
      `  tool: ${tool}`,
      `  agent: ${agent}`,
      `  risk: ${risk}`,
      ...(reason === undefined ? [] : [`  reason: ${reason}`]),
      ...(tool === "propose" && isShownProposal(args)
        ? proposalLines(args).map((line) => `  ${line}`)
        : [`  arguments: ${JSON.stringify(args, null, 2).replaceAll("\n", "\n  ")}`]),
    ].join("\n"),
  );

async function showPause(
  connection: LocalConnection,
  { params }: Extract<Notice, { method: "run.paused" }>,
  terminal: Terminal,
): Promise<number> {
  const { err } = terminal;
  const items = await allApprovals(connection);
  if (!Array.isArray(items)) return reject(items, terminal);
  const waiting = items.filter(({ id }) => params.approvals.includes(id));
  if (waiting.length > 0) err("The run waits for your approval:");
  for (const item of waiting) {
    err(showApproval(item));
    err(`Decide with \`hn approve ${item.id}\` or \`hn reject ${item.id}\`.`);
  }
  // No agentd took the decision, or somebody was faster.
  if (waiting.length === 0) {
    err("The call is decided already. If the run did not go on, decide again or restart hostd.");
  }
  return 1;
}

export const approvals = (terminal: Terminal) =>
  withHost(terminal, async (connection) => {
    const items = await allApprovals(connection);
    if (!Array.isArray(items)) return reject(items, terminal);
    if (items.length === 0) terminal.out("Nothing waits for your approval.");
    for (const item of items) terminal.out(showApproval(item));
    if (items.length > 0) terminal.err("Decide with `hn approve <id>` or `hn reject <id>`.");
    return 0;
  });

export const memory = (terminal: Terminal) =>
  withHost(terminal, async ({ request }) => {
    const notes = await all<Note>((from) => request("memory.list", from));
    if (!Array.isArray(notes)) return reject(notes, terminal);
    if (notes.length === 0) terminal.out("There are no notes.");
    for (const { id, state, owner, data_class, text } of notes) {
      // Indented, so that a note cannot look like another one.
      const lines = visible(text).replaceAll("\n", "\n    ");
      terminal.out(`${id}  ${state}  ${visible(owner ?? "global")}  ${data_class}\n    ${lines}`);
    }
    return 0;
  });

/** Puts a candidate in force, or deletes a note (C-19). */
export const changeMemory = (id: string, action: "promote" | "discard", terminal: Terminal) =>
  withHost(terminal, async ({ request }) => {
    const answer = await request(`memory.${action}`, { id });
    if (answer.status === "refused" && answer.code === "not_found") {
      terminal.err(
        action === "promote"
          ? "There is no such note among the candidates."
          : "There is no such note.",
      );
      return 1;
    }
    if (answer.status === "refused" && answer.detail === "memory.full") {
      terminal.err("That agent has too many active notes. Discard one of them first.");
      return 1;
    }
    if (answer.status !== "ack") return reject(answer, terminal);
    terminal.out(action === "promote" ? "Promoted." : "Discarded.");
    return 0;
  });

export async function status(terminal: Terminal): Promise<number> {
  const { out } = terminal;
  const connection = await connect(terminal);
  if (!connection) {
    out("hostd: not running");
    return 1;
  }
  try {
    const host = await connection.request("status", {});
    if (host.status !== "host") {
      return reject(host, terminal);
    }
    const { agents, routing } = host;
    out(`hostd: running, version ${host.host_version}`);
    out(
      agents.status === "ready"
        ? "agents: can start here"
        : `agents: cannot start here (${agents.code})`,
    );
    if (!routing) {
      out("models: no usable model-routing.json");
      return 0;
    }
    out(`models: routing ${routing.version}, ${routing.status}`);
    for (const { tier, provider, model } of routing.tiers)
      out(printable(`  ${tier}: ${provider}, ${model}`));
    for (const line of budgetLines(host.budget)) out(line);
    return 0;
  } finally {
    connection.close();
  }
}
