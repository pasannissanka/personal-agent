/** What `hn rules` and `hn agents` share: the user's own registry objects, through the running hostd (ADR-0050). */
import type { LocalRequest } from "@hn/spec-schema";
import type { LocalConnection, LocalResult } from "../transport/index";
import { all, reject, type Terminal } from "./client";

export type LocalObject = Extract<LocalResult, { status: "objects" }>["items"][number];
export type Preview = Extract<LocalResult, { status: "change" }>;
type Change = Extract<LocalRequest, { method: "object.preview" }>["params"]["change"];
type Refusal = Extract<LocalResult, { status: "refused" }>;

/** For a command that can ask before it changes something. */
export interface AskingTerminal extends Terminal {
  confirm: (question: string) => Promise<boolean>;
}

/** Why hostd did not make the change. Undefined where the general answer fits. */
export type Reasons = (refusal: Refusal) => string | undefined;

export const objectsOf = ({ request }: LocalConnection, kind: LocalObject["kind"]) =>
  all<LocalObject>((from) => request("object.list", { kind, ...from }));

export const whoseOf = ({ author }: LocalObject) =>
  author === "user" ? "yours" : `from ${author}`;

function whyNot(answer: LocalResult, reasons: Reasons, terminal: Terminal): 1 {
  const text =
    answer.status !== "refused"
      ? undefined
      : answer.code === "changed"
        ? "Something has changed since, so nothing was done. Try again."
        : reasons(answer);
  if (text === undefined) return reject(answer, terminal);
  terminal.err(text);
  return 1;
}

interface Words {
  kind: LocalObject["kind"];
  show: (preview: Preview) => string | undefined;
  done: string;
  reasons: Reasons;
}

/** Whether hostd said what the change does. Nobody can agree to a change that they were not shown. */
const isComplete = ({ effect }: Preview, { action }: Change, kind: Words["kind"]) =>
  effect.kind === kind &&
  // Any agent can be removed, also one whose grants a later hostd cannot read.
  (effect.kind !== "agent" || action === "retire" || effect.after !== null);

/**
 * Lets hostd say what the change does, and makes exactly that change. `show` shows it and gives the question to the
 * user, or nothing when no answer is needed.
 */
export async function makeChange(
  { request }: LocalConnection,
  change: Change,
  { kind, show, done, reasons }: Words,
  terminal: AskingTerminal,
): Promise<number> {
  const preview = await request("object.preview", { change });
  if (preview.status !== "change") return whyNot(preview, reasons, terminal);
  if (!isComplete(preview, change, kind)) return reject(preview, terminal);
  const question = show(preview);
  if (question !== undefined && !(await terminal.confirm(question))) {
    terminal.err("Nothing was changed.");
    return 1;
  }
  const { change_hash } = preview;
  const answer = await request("object.apply", { change, change_hash });
  if (answer.status !== "ack") return whyNot(answer, reasons, terminal);
  terminal.out(done);
  return 0;
}

/** The object with this id, the user's own first. */
export const named = (objects: readonly LocalObject[], id: string) =>
  objects.find((o) => o.id === id && o.author === "user") ?? objects.find((o) => o.id === id);
