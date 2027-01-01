/** `hn conversations`: the user's earlier questions and their answers, through the running hostd. */
import { visible } from "@hn/spec-runtime";
import type { LocalConnection, LocalResult } from "../transport/index";
import { localTime } from "./budget";
import { all, reject, type Terminal, withHost } from "./client";
import type { AskingTerminal } from "./objects";

type Conversation = Extract<LocalResult, { status: "conversations" }>["items"][number];
type Turn = Extract<LocalResult, { status: "conversation" }>["items"][number];

/** Indented, so that no text can look like a line of ours. */
const indented = (text: string) => `    ${visible(text).replaceAll("\n", "\n    ")}`;

const show = ({ id, last_at, first_question }: Conversation) =>
  `${id}  ${localTime(last_at)}\n${indented(first_question.text)}`;

const listOf = ({ request }: LocalConnection) =>
  all<Conversation>((from) => request("conversation.list", from));

function refuse(answer: LocalResult, terminal: Terminal): 1 {
  if (answer.status !== "refused" || answer.code !== "not_found") return reject(answer, terminal);
  terminal.err("There is no such conversation. `hn conversations` lists them.");
  return 1;
}

export const conversations = (terminal: Terminal) =>
  withHost(terminal, async (connection) => {
    const items = await listOf(connection);
    if (!Array.isArray(items)) {
      if (items.status !== "refused" || items.code !== "not_found") return reject(items, terminal);
      terminal.err("A conversation was deleted while `hn` read the list. Try again.");
      return 1;
    }
    if (items.length === 0) terminal.out("There are no conversations.");
    for (const item of items) terminal.out(show(item));
    return 0;
  });

function showEnd(end: Turn["end"]): string {
  if (!end) return "No answer yet: the agent works on it or waits for you.";
  if (end.outcome === "cancelled") return "Cancelled.";
  if (end.outcome === "failed") return visible(`Failed: ${end.code}`);
  return end.answer ? `Answer:\n${indented(end.answer.text)}` : "It ended without an answer.";
}

/** As it was held: the oldest question first. */
export const showConversation = (id: string, terminal: Terminal) =>
  withHost(terminal, async ({ request }) => {
    const turns = await all<Turn & { id: string }>(async (from) => {
      const page = await request("conversation.read", { conversation_id: id, ...from });
      if (page.status !== "conversation") return page;
      return { ...page, items: page.items.map((turn) => ({ ...turn, id: turn.run_id })) };
    });
    if (!Array.isArray(turns)) return refuse(turns, terminal);
    for (const { asked_at, question, end } of turns.reverse()) {
      terminal.out(`Question, ${localTime(asked_at)}:\n${indented(question.text)}`);
      terminal.out(showEnd(end));
    }
    return 0;
  });

export const deleteConversation = (id: string, terminal: AskingTerminal) =>
  withHost(terminal, async (connection) => {
    const { out, err, confirm } = terminal;
    const items = await listOf(connection);
    if (!Array.isArray(items)) return refuse(items, terminal);
    const item = items.find((one) => one.id === id);
    if (!item) return refuse({ status: "refused", code: "not_found" }, terminal);
    err(show(item));
    err(
      "It is never shown or sent to a model again. If it waits for you, its run ends. Its text stays in the event log of this node, and saved notes stay.",
    );
    if (!(await confirm("Delete this conversation?"))) {
      err("Nothing was deleted.");
      return 1;
    }
    const answer = await connection.request("conversation.delete", { conversation_id: id });
    if (answer.status === "refused" && answer.code === "busy") {
      err("An agent works in this conversation. Try again when it is done.");
      return 1;
    }
    if (answer.status !== "ack") return refuse(answer, terminal);
    out("The conversation is deleted.");
    return 0;
  });
