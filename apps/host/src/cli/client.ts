/** `hn ask` and `hn status`: local clients of the running hostd (ADR-0046). They never open the node themselves. */
import {
  connectLocal,
  type LocalConnection,
  type LocalResult,
  type Notice,
  TransportError,
} from "../transport/index";

export interface Terminal {
  dataDir: string;
  /** Each gets one line, without its end. */
  out: (line: string) => void;
  err: (line: string) => void;
  /** Aborted when the user stops `hn`. */
  stop: AbortSignal;
}

type Ended = Extract<Notice, { method: "run.paused" | "run.ended" }>;
type Progress = Extract<Notice, { method: "run.progress" }>["params"];
type Refusal = Extract<LocalResult, { status: "refused" }>;

/** What the contract has room for. hostd would close the connection without saying why. */
const MAX_TEXT = 65_536;
const HOW_TO_START =
  "No hostd runs on this data directory; start it with `hn` in another terminal.";

/** A model wrote the text. A terminal acts on control characters, and overrides of the direction hide what it says. */
export const printable = (text: string) =>
  text.replace(/(?![\n\t])[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu, "");

const isNotRunning = (error: unknown) =>
  error instanceof TransportError && error.code === "transport.not_running";

function whyRefused({ code, detail }: Refusal): string {
  switch (code) {
    case "busy":
      return "hostd works on another question; ask again when that is done.";
    case "no_routing":
      return "There is no active model-routing.json in the data directory.";
    case "agents_unavailable":
      return `No agent can start here: ${detail ?? code}. The output of hostd can say more.`;
    case "stopping":
      return "hostd is stopping.";
    default:
      return `hostd refused: ${code}`;
  }
}

function report(event: Ended, { out, err }: Terminal): number {
  if (event.method === "run.paused") {
    err("The run waits for an approval, which hn cannot give yet.");
    return 1;
  }
  const { end } = event.params;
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

/** Asks for the words that the user typed as arguments. Nothing else may come here: hostd trusts them (C-19). */
export async function ask(typed: string, terminal: Terminal): Promise<number> {
  const { err } = terminal;
  if (typed.length > MAX_TEXT) {
    err(`The question is too long: more than ${MAX_TEXT} characters.`);
    return 1;
  }
  let last = "";
  const showStep = ({ agent, step }: Progress) => {
    const line = `${agent}: ${step.kind === "tool" ? `uses ${step.tool}` : "thinking"}`;
    if (line !== last) err(line);
    last = line;
  };
  // This connection asks one question, so every event is about its run.
  const over = Promise.withResolvers<Ended>();
  const connection = await connect(terminal, (event) =>
    event.method === "run.progress" ? showStep(event.params) : over.resolve(event),
  );
  if (!connection) return 1;
  try {
    return await follow(connection, typed, over.promise, terminal);
  } finally {
    connection.close();
  }
}

async function follow(
  { request, closed }: LocalConnection,
  text: string,
  over: Promise<Ended>,
  terminal: Terminal,
): Promise<number> {
  const { err, stop } = terminal;
  const answer = await request("ask", { text, typed: true });
  if (answer.status !== "started") {
    err(answer.status === "refused" ? whyRefused(answer) : "hostd gave an unexpected answer.");
    return 1;
  }
  const { run_id } = answer;
  // A run goes on without its client. When it is over already, its end is on the way.
  const cancel = () => void request("run.cancel", { run_id }).catch(() => {});
  stop.addEventListener("abort", cancel, { once: true });
  if (stop.aborted) cancel();
  try {
    const event = await Promise.race([over, closed]);
    if (event) return report(event, terminal);
    err("hostd closed the connection before the run was over.");
    return 1;
  } finally {
    stop.removeEventListener("abort", cancel);
  }
}

export async function status(terminal: Terminal): Promise<number> {
  const { out, err } = terminal;
  const connection = await connect(terminal);
  if (!connection) {
    out("hostd: not running");
    return 1;
  }
  try {
    const host = await connection.request("status", {});
    if (host.status !== "host") {
      err(host.status === "refused" ? whyRefused(host) : "hostd gave an unexpected answer.");
      return 1;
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
    return 0;
  } finally {
    connection.close();
  }
}
