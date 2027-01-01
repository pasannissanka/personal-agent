/** The commands of `hn` that are local clients of the running hostd (ADR-0046). They never open the node themselves. */
import { proposalLines, proposalOf, visible } from "@hn/spec-runtime";
import {
  connectLocal,
  type LocalConnection,
  type LocalResult,
  type Notice,
  TransportError,
} from "../transport/index";
import { failedVersion } from "../update/index";
import { budgetLines, localTime } from "./budget";

export interface Terminal {
  dataDir: string;
  /** Each gets one line, without its end. */
  out: (line: string) => void;
  err: (line: string) => void;
  /** Aborted when the user stops `hn`. */
  stop: AbortSignal;
  /** `hn` and hostd run in a container, where the advice for an installation does not fit. */
  isContainer?: boolean;
  /** Asks the person at the terminal. Undefined when nobody types there, or they gave no answer. */
  readLine?: (question: string) => Promise<string | undefined>;
}

type RunEnded = Extract<Notice, { method: "run.ended" }>;
/** With how many answers of the user hostd had taken when it came. */
type Told = (RunEnded | Extract<Notice, { method: "run.paused" | "run.asked" }>) & {
  after: number;
};
type Progress = Extract<Notice, { method: "run.progress" }>["params"];
type Refusal = Extract<LocalResult, { status: "refused" }>;
type Approval = Extract<LocalResult, { status: "approvals" }>["items"][number];
type Question = Extract<LocalResult, { status: "questions" }>["items"][number];
type Note = Extract<LocalResult, { status: "memory" }>["items"][number];

/** What the contract has room for. hostd would close the connection without saying why. */
const MAX_TEXT = 65_536;
const HOW_TO_START =
  "No hostd runs on this data directory; start it with `hn` in another terminal.";

/** A model wrote the text. A terminal acts on control characters, and overrides of the direction hide what it says. */
export const printable = (text: string) =>
  text.replace(/(?![\n\t])[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu, "");

const HOW_TO_START_CONTAINER =
  "No hostd runs on this data directory. On the host, `docker compose up -d` starts it, and `docker compose logs` says why it ended.";

const isNotRunning = (error: unknown) =>
  error instanceof TransportError && error.code === "transport.not_running";

/** What the user can do about the usual causes. */
const NO_AGENTS: Readonly<Record<string, string>> = {
  "jail.userns_blocked":
    "This system lets no jail make a user namespace. On Ubuntu that takes the AppArmor profile of Home Node.",
  "jail.bwrap_missing": "The jail needs bubblewrap. Install the package bubblewrap.",
  "jail.landlock_too_old": "The jail needs Linux 6.7 or later.",
  "launcher.no_limits": "hostd has no cgroup of its own. Start it as the service homenode.",
};

const OUR_COMPOSE = "Start the container with the compose.yaml of Home Node";
const NO_NAMESPACE = `The container lets the jail make no namespace. ${OUR_COMPOSE}, which names its seccomp profile, and where the host uses AppArmor, load the profile of Home Node there.`;
/** The same in a container (docs/ops/docker.md). */
const NO_AGENTS_CONTAINER: Readonly<Record<string, string>> = {
  "jail.userns_blocked": NO_NAMESPACE,
  "jail.bwrap_failed": NO_NAMESPACE,
  "jail.bwrap_missing": "The image has no bubblewrap. Build it again.",
  "jail.landlock_too_old": "The jail needs Linux 6.7 or later on the host of the container.",
  "launcher.no_limits": `hostd cannot make cgroups in this container. ${OUR_COMPOSE}, with Docker 28 or later on a host with cgroup v2.`,
  "launcher.no_status": `The jail did not start. The container must not have no-new-privileges. ${OUR_COMPOSE}.`,
};
const adviceFor = (code: string, { isContainer }: Terminal): string | undefined =>
  (isContainer ? NO_AGENTS_CONTAINER : NO_AGENTS)[code];

function whyRefused({ code, detail }: Refusal, terminal: Terminal): string {
  switch (code) {
    case "busy":
      return "hostd works on another question. Try again when it is done; `hn approvals` and `hn questions` show whether it waits for you.";
    case "no_routing":
      return "There is no active model-routing.json in the data directory.";
    case "agents_unavailable":
      return `No agent can start here: ${detail ?? code}. ${adviceFor(detail ?? "", terminal) ?? "The output of hostd can say more."}`;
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
    if (!isNotRunning(error)) throw error;
    const how = terminal.isContainer ? HOW_TO_START_CONTAINER : HOW_TO_START;
    terminal.err(`transport.not_running: ${how}`);
    return undefined;
  }
}

const UNEXPECTED = "hostd gave an unexpected answer.";

/** For an answer that is not the one that was asked for. */
export function reject(answer: LocalResult, terminal: Terminal): 1 {
  terminal.err(answer.status === "refused" ? whyRefused(answer, terminal) : UNEXPECTED);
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

/** The events that `follow` acts on, in their order. */
function inbox() {
  const events: Told[] = [];
  let wake = () => {};
  const put = (event: Told) => {
    events.push(event);
    wake();
  };
  /** Undefined once `closed` has resolved and nothing is left. */
  async function next(closed: Promise<void>): Promise<Told | undefined> {
    if (events.length === 0) {
      await Promise.race([
        closed,
        new Promise<void>((resolve) => {
          wake = resolve;
        }),
      ]);
    }
    return events.shift();
  }
  return { put, next };
}

/** Starts a run, or lets one go on, and shows what comes of it. The user can answer its questions right here. */
async function follow(
  terminal: Terminal,
  start: (connection: LocalConnection) => Promise<LocalResult>,
  refuse = reject,
): Promise<number> {
  const { err, stop } = terminal;
  let last = "";
  const showStep = ({ agent, step }: Progress) => {
    const line = `${agent}: ${step.kind === "tool" ? `uses ${step.tool}` : "thinking"}`;
    if (line !== last) err(line);
    last = line;
  };
  // This connection starts one thing, so every event is about its run.
  let answers = 0;
  const { put, next } = inbox();
  const onEvent = (event: Notice) => {
    if (event.method === "run.progress") showStep(event.params);
    else put({ ...event, after: answers });
  };
  return withHost(
    terminal,
    async (connection) => {
      const answer = await start(connection);
      if (answer.status !== "started") return refuse(answer, terminal);
      const { run_id, earlier_withheld } = answer;
      if (earlier_withheld) err(WITHHELD);
      // A run goes on without its client. When it is over already, its end is on the way.
      const cancel = () => void connection.request("run.cancel", { run_id }).catch(() => {});
      stop.addEventListener("abort", cancel, { once: true });
      if (stop.aborted) cancel();
      try {
        for (;;) {
          const event = await next(connection.closed);
          if (event?.method === "run.ended") return report(event, terminal);
          if (event?.method === "run.paused") return await showPause(connection, event, terminal);
          if (!event) {
            err("hostd closed the connection before the run was over.");
            return 1;
          }
          const { questions } = event.params;
          const taken = await takeAnswers(connection, questions, terminal, () => answers++);
          if (taken === "none" && event.after === answers) {
            // No agentd took the answer, or somebody was faster.
            err("The question is answered already. If the run did not go on, restart hostd.");
          } else if (taken !== "stopped") continue;
          return 1;
        }
      } finally {
        stop.removeEventListener("abort", cancel);
      }
    },
    onEvent,
  );
}

/** The model does not hear of it (C-04). */
const WITHHELD =
  "A part of this conversation was left out: this model may not see it. The agent does not know that.";

/** Asks for the words that the user typed as arguments. Nothing else may come here: hostd trusts them (C-19). */
export async function ask(
  typed: string,
  terminal: Terminal,
  { goesOn = false } = {},
): Promise<number> {
  if (typed.length > MAX_TEXT) {
    terminal.err(`The question is too long: more than ${MAX_TEXT} characters.`);
    return 1;
  }
  const question = { text: typed, typed: true };
  if (!goesOn) return follow(terminal, ({ request }) => request("ask", question));
  const start = async ({ request }: LocalConnection) => {
    // The one with the latest question comes first.
    const list = await request("conversation.list", {});
    if (list.status !== "conversations") return list;
    const [last] = list.items;
    if (!last) return { status: "refused", code: "not_found" } as const;
    return request("ask", { ...question, conversation_id: last.id });
  };
  return follow(terminal, start, (answer) => {
    if (answer.status !== "refused" || answer.code !== "not_found") return reject(answer, terminal);
    terminal.err("There is no conversation to go on with.");
    return 1;
  });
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

function showApproval({ id, tool, agent, risk, reason, args }: Approval): string {
  const proposal = proposalOf(tool, args);
  return visible(
    [
      id,
      `  tool: ${tool}`,
      `  agent: ${agent}`,
      `  risk: ${risk}`,
      ...(reason === undefined ? [] : [`  reason: ${reason}`]),
      ...(proposal
        ? proposalLines(proposal).map((line) => `  ${line}`)
        : [`  arguments: ${JSON.stringify(args, null, 2).replaceAll("\n", "\n  ")}`]),
    ].join("\n"),
  );
}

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
  const questions = (await openQuestions(connection)).filter((q) => q.run_id === params.run_id);
  for (const item of questions) {
    err(showQuestion(item));
    err(howToAnswer(item));
  }
  // No agentd took the decision, or somebody was faster.
  if (waiting.length + questions.length === 0) {
    err("The call is decided already. If the run did not go on, decide again or restart hostd.");
  }
  return 1;
}

/** Those that wait for the user's answer. */
const allQuestions = ({ request }: LocalConnection) =>
  all<Question>((from) => request("question.list", from));

/** The same as an extra to something else, so none when hostd is too old to have any. */
async function openQuestions(connection: LocalConnection): Promise<Question[]> {
  try {
    const items = await allQuestions(connection);
    return Array.isArray(items) ? items : [];
  } catch (error) {
    if (error instanceof TransportError && error.code === "transport.old_host") return [];
    throw error;
  }
}

/** A model wrote the question and the choices. Further lines are indented, so that none can look like one of ours. */
const showQuestion = ({ id, agent, text, choices, untrusted }: Question) =>
  visible(
    [
      id,
      `  agent: ${agent}`,
      `  question: ${text.replaceAll("\n", "\n      ")}`,
      ...choices.map((choice, at) => `  ${at + 1}. ${choice.replaceAll("\n", "\n      ")}`),
      ...(untrusted ? ["  note: The run has read text that you did not write."] : []),
    ].join("\n"),
  );

/** Said before every answer (C-13). */
const NO_APPROVAL = "Your answer approves nothing. Never give a password or a code.";
const howToAnswer = ({ id, choices }: Question) =>
  `${NO_APPROVAL} Answer with \`hn answer ${id} <${choices.length > 0 ? "number or text" : "text"}>\`.`;

/** The number of a choice stands for it. Everything else is what the user typed: nothing else may come here (C-19). */
const answerTo = (choices: readonly string[], typed: string) => {
  const index = /^[1-9]$/.test(typed) ? Number(typed) - 1 : -1;
  return choices[index] === undefined
    ? ({ kind: "text", text: typed, typed: true } as const)
    : ({ kind: "choice", index } as const);
};

const isTooLong = (text: string, { err }: Terminal) => {
  if (text.length > MAX_TEXT) err(`The answer is too long: more than ${MAX_TEXT} characters.`);
  return text.length > MAX_TEXT;
};

function refuseAnswer(answer: LocalResult, terminal: Terminal): 1 {
  const { err } = terminal;
  const code = answer.status === "refused" ? answer.code : undefined;
  if (code === "not_found") err("There is no such question. `hn questions` lists what waits.");
  else if (code === "not_pending") {
    err("That question is answered already, or its run has ended.");
  } else {
    if (code === "agents_unavailable") {
      err("Your answer is kept. Restart hostd, and the run goes on with it.");
    }
    reject(answer, terminal);
  }
  return 1;
}

/**
 * Shows the questions that a run waits for and takes the answers. "none" when all of them are answered already,
 * "stopped" when nobody types here or hostd did not take an answer.
 */
async function takeAnswers(
  connection: LocalConnection,
  ids: readonly string[],
  terminal: Terminal,
  onTaken: () => void,
): Promise<"taken" | "none" | "stopped"> {
  const { err, readLine } = terminal;
  const items = (await openQuestions(connection)).filter(({ id }) => ids.includes(id));
  for (const item of items) {
    const { id, choices } = item;
    err("The run waits for your answer:");
    err(showQuestion(item));
    const how = choices.length > 0 ? "The number of a choice, or your own words:" : "Your answer:";
    const typed = (await readLine?.(`${NO_APPROVAL} ${how}`))?.trim();
    if (!typed || isTooLong(typed, terminal)) {
      err(howToAnswer(item));
      return "stopped";
    }
    const answer = answerTo(choices, typed);
    const reply = await connection.request("question.answer", { question_id: id, answer });
    if (reply.status === "started") onTaken();
    // When somebody was faster, the run goes on with that answer.
    else if (reply.status !== "refused" || reply.code !== "not_pending") {
      refuseAnswer(reply, terminal);
      return "stopped";
    }
  }
  return items.length > 0 ? "taken" : "none";
}

export const questions = (terminal: Terminal) =>
  withHost(terminal, async (connection) => {
    const items = await allQuestions(connection);
    if (!Array.isArray(items)) return reject(items, terminal);
    if (items.length === 0) terminal.out("No question waits for your answer.");
    for (const item of items) terminal.out(showQuestion(item));
    if (items.length > 0) {
      terminal.err(`${NO_APPROVAL} Answer with \`hn answer <id> <number or text>\`.`);
    }
    return 0;
  });

/** Answers with the words that the user typed as arguments, or with the choice that they gave the number of. */
export async function answer(id: string, typed: string, terminal: Terminal): Promise<number> {
  if (isTooLong(typed, terminal)) return 1;
  const give = async (connection: LocalConnection) => {
    const items = await allQuestions(connection);
    if (!Array.isArray(items)) return items;
    const { choices = [] } = items.find((item) => item.id === id) ?? {};
    const answer = answerTo(choices, typed);
    return connection.request("question.answer", { question_id: id, answer });
  };
  return follow(terminal, give, refuseAnswer);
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
  const failed = failedVersion(terminal.dataDir);
  const wentBack = () => {
    if (failed)
      out(`update: version ${failed.version} failed (${failed.code ?? "it did not start"})`);
  };
  if (!connection) {
    out("hostd: not running");
    wentBack();
    return 1;
  }
  try {
    const host = await connection.request("status", {});
    if (host.status !== "host") {
      return reject(host, terminal);
    }
    const { agents, routing } = host;
    const questions = await openQuestions(connection);
    out(`hostd: running, version ${host.host_version}`);
    wentBack();
    out(
      agents.status === "ready"
        ? "agents: can start here"
        : `agents: cannot start here (${agents.code})`,
    );
    const why = agents.status === "ready" ? undefined : adviceFor(agents.code, terminal);
    if (why) out(`  ${why}`);
    if (questions.length > 0) {
      out(`questions: ${questions.length} open; \`hn questions\` shows them`);
      for (const { id, agent } of questions) out(visible(`  ${id}, from ${agent}`));
    }
    if (!routing) {
      out("models: no usable model-routing.json; run `hn setup`");
      return 0;
    }
    out(`models: routing ${routing.version}, ${routing.status}`);
    for (const { tier, provider, model } of routing.tiers)
      out(printable(`  ${tier}: ${provider}, ${model}`));
    for (const line of budgetLines(host.budget)) out(line);
    // So that the user notices a change that another program made (ADR-0055).
    if (host.setup_changed_at) {
      out(`models last changed: ${localTime(host.setup_changed_at)}`);
    }
    return 0;
  } finally {
    connection.close();
  }
}

/** Asks hostd to stop in order, and waits until it has: it keeps the connection until its database is closed. */
export async function stopHost(terminal: Terminal): Promise<number> {
  return withHost(terminal, async (connection) => {
    const answer = await connection.request("stop", {});
    if (answer.status !== "ack") return reject(answer, terminal);
    await connection.closed;
    terminal.out("hostd has stopped.");
    return 0;
  });
}
