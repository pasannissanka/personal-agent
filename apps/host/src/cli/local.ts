/** What a local client can ask of a running hostd (ADR-0046). */
import { redact } from "@hn/log";
import pkg from "../../package.json";
import { parseProposal } from "../harness/proposals/index";
import { answerIn, cut, type Turn } from "../harness/sessions/index";
import {
  applyChange,
  type ObjectChange,
  previewChange,
  type RegistryError,
  readSurface,
} from "../registry/index";
import type {
  LocalCall,
  LocalHandler,
  LocalPeer,
  LocalResult,
  Notice,
  Reply,
} from "../transport/index";
import { type Answer, codeOf, type HostNode, launchCodeOf, type Watcher } from "./node";

export const HOST_VERSION = pkg.version;

type Pending = ReturnType<HostNode["pending"]>[number];
type Refusal = Extract<LocalResult, { status: "refused" }>;
const REFUSALS: Readonly<Record<string, Refusal["code"]>> = {
  "cli.busy": "busy",
  "cli.no_routing": "no_routing",
  "cli.no_agent": "no_agent",
  "cli.not_found": "not_found",
  "cli.not_pending": "not_pending",
  "cli.stopping": "stopping",
};
const refused = (code: Refusal["code"], detail?: string): Reply => ({
  result: { status: "refused", code, ...(detail !== undefined && { detail }) },
});

/** The contract has room for 64 characters of a code. agentd can send more. */
const short = (code: string) => (code.length <= 64 ? code : "run.failed");

/** A page of a list: small enough that a client which reads slowly is not dropped for it. */
const PAGE_ITEMS = 50;
const PAGE_BYTES = 1024 * 1024;

function page<T>(all: readonly T[], after: string | undefined, keyOf: (item: T) => string) {
  return firstOf(after === undefined ? all : all.filter((item) => keyOf(item) > after));
}

/** As much of `rest` as one page holds. */
function firstOf<T>(rest: readonly T[]) {
  const items: T[] = [];
  let bytes = 0;
  for (const item of rest.slice(0, PAGE_ITEMS)) {
    bytes += Buffer.byteLength(JSON.stringify(item));
    if (items.length > 0 && bytes > PAGE_BYTES) break;
    items.push(item);
  }
  return { items, more: items.length < rest.length };
}

const noticesOf = (peer: LocalPeer, run_id: string, answer: Answer): Notice[] => {
  if (answer.outcome === "paused") {
    const { approvals, questions } = answer;
    if (approvals.length === 0 && !peer.knows("run.asked")) {
      // It could not answer, and would wait for ever. The run itself goes on once a newer client answers.
      const end = { outcome: "failed", code: "local.client_too_old" } as const;
      return [{ method: "run.ended", params: { run_id, end } }];
    }
    return [
      ...(approvals.length > 0
        ? [{ method: "run.paused", params: { run_id, approvals } } as const]
        : []),
      ...(questions.length > 0
        ? [{ method: "run.asked", params: { run_id, questions } } as const]
        : []),
    ];
  }
  const { outcome } = answer;
  const end =
    outcome === "completed"
      ? { outcome, ...(answer.text !== "" && { text: answer.text }) }
      : outcome === "failed"
        ? { outcome, code: short(answer.code) }
        : { outcome };
  return [{ method: "run.ended", params: { run_id, end } }];
};

/** Passes on what happens to a run, but only once the client knows the run. */
function follow(node: HostNode, peer: LocalPeer) {
  type Tell = (run_id: string) => Notice[];
  const early: Tell[] = [];
  let show = (tell: Tell): void => {
    early.push(tell);
  };
  const watcher: Watcher = {
    key: peer,
    onStep: (step) => show((run_id) => [{ method: "run.progress", params: { run_id, ...step } }]),
    onAnswer: (answer) => show((run_id) => noticesOf(peer, run_id, answer)),
  };
  const started = (run_id: string): Reply => {
    const earlier_withheld = node.sessions.isEarlierWithheld(run_id);
    return {
      result: {
        status: "started",
        run_id,
        ...inConversation(node, run_id),
        ...(earlier_withheld !== undefined && { earlier_withheld }),
      },
      after: () => {
        show = (tell) => {
          for (const notice of tell(run_id)) peer.send(notice);
        };
        for (const tell of early) show(tell);
      },
    };
  };
  return { watcher, started };
}

/** The answer to a request that the node refused. Any other error is one of hostd. */
function refusalOf(error: unknown): Reply {
  const code = codeOf(error);
  if (code === undefined) throw error;
  const known = REFUSALS[code];
  return known ? refused(known) : refused("agents_unavailable", launchCodeOf(error));
}

type Ask = Extract<LocalCall, { method: "ask" }>["params"];

async function ask(
  node: HostNode,
  peer: LocalPeer,
  { text, typed, conversation_id: conversation }: Ask,
): Promise<Reply> {
  const accepted = Promise.withResolvers<string>();
  const { watcher, started } = follow(node, peer);
  try {
    const over = node.ask(text, { typed, conversation, onStarted: accepted.resolve, ...watcher });
    const runId = await Promise.race([accepted.promise, over.then(() => undefined)]);
    // Undefined when hostd stopped while agentd started. The run goes on without the client.
    return runId === undefined ? refused("stopping") : started(runId);
  } catch (error) {
    return refusalOf(error);
  }
}

/** Gives the node the user's word on a call or a question. Its run goes on, and the client hears of it. */
async function goOn(
  node: HostNode,
  peer: LocalPeer,
  give: (watcher: Watcher) => Promise<string>,
): Promise<Reply> {
  const { watcher, started } = follow(node, peer);
  try {
    return started(await give(watcher));
  } catch (error) {
    return refusalOf(error);
  }
}

const reasonOf = (tool: string, risk: string, isUntrusted: boolean) =>
  [
    risk === "irreversible"
      ? "It cannot be undone, so every such call asks."
      : tool === "propose"
        ? "It changes your records and there is no undo yet, so every such call asks."
        : "The permissions of this node say that this call asks first.",
    ...(isUntrusted ? ["The run has read text that you did not write."] : []),
  ].join(" ");

/** The arguments, and for a Proposal also what its records are now. No Proposal can have these two keys. */
function shownArgs({ proposals }: HostNode, { tool, args, basis }: Pending) {
  const { proposal } = tool === "propose" ? parseProposal(args) : {};
  if (!proposal) return args;
  const { records, isStale } = proposals.view(proposal, basis);
  return { ...args, records, is_stale: isStale };
}

/** The conversation of a run, when it has one. */
const inConversation = ({ sessions }: HostNode, run: string) => {
  const conversation_id = sessions.conversationOf(run);
  return conversation_id ? { conversation_id } : {};
};

function listApprovals(node: HostNode, after: string | undefined): Reply {
  const all = node.pending().flatMap((pending) => {
    const { id, root, run, tool, risk } = pending;
    // The kernel makes no approval for money (C-13).
    return risk === "money"
      ? []
      : [
          {
            id,
            run_id: root,
            agent: run.agent,
            tool,
            args: shownArgs(node, pending),
            risk,
            reason: reasonOf(tool, risk, run.untrusted),
            ...inConversation(node, root),
          },
        ];
  });
  return { result: { status: "approvals", ...page(all, after, ({ id }) => id) } };
}

function listQuestions(node: HostNode, after: string | undefined): Reply {
  const all = node.questions().map(({ id, root, run, asked }) => ({
    id,
    run_id: root,
    agent: run.agent,
    text: asked.question,
    choices: asked.choices ?? [],
    untrusted: run.untrusted,
    ...inConversation(node, root),
  }));
  return { result: { status: "questions", ...page(all, after, ({ id }) => id) } };
}

function listMemory({ memory }: HostNode, after: string | undefined): Reply {
  const all = memory.list().map(({ id, owner, state, text, dataClass: data_class }) => ({
    id,
    owner,
    state,
    text,
    data_class,
  }));
  return { result: { status: "memory", ...page(all, after, ({ id }) => id) } };
}

/** The contract has room for this much of a question in the list. */
const MAX_FIRST_QUESTION = 256;

/** The latest first, so `after` is a place in the list and not a lower bound. */
function listConversations({ sessions }: HostNode, after: string | undefined): Reply {
  const all = sessions.conversations.list();
  const at = after === undefined ? -1 : all.findIndex(({ id }) => id === after);
  // Deleted since the last page. The client has to start again.
  if (after !== undefined && at < 0) return refused("not_found");
  const rest = all.slice(at + 1).map(({ id, startedAt, lastAt, firstQuestion }) => ({
    id,
    started_at: startedAt,
    last_at: lastAt,
    first_question: { ...firstQuestion, text: cut(firstQuestion.text, MAX_FIRST_QUESTION) },
  }));
  return { result: { status: "conversations", ...firstOf(rest) } };
}

function endOf({ end, mark }: Turn) {
  if (!end) return null;
  if (end.outcome === "completed") {
    const text = answerIn(end);
    const answer = text !== undefined && { text, data_class: mark, written_by: "model" as const };
    return { outcome: end.outcome, ...(answer && { answer }) };
  }
  if (end.error_code === "CANCELLED") return { outcome: "cancelled" as const };
  return { outcome: "failed" as const, code: short(end.error_code ?? "run.stopped") };
}

function readConversation(
  { sessions }: HostNode,
  { conversation_id, after }: Extract<LocalCall, { method: "conversation.read" }>["params"],
): Reply {
  const all = sessions.conversations.turns(conversation_id);
  const at = after === undefined ? -1 : all.findIndex(({ runId }) => runId === after);
  if (all.length === 0 || (after !== undefined && at < 0)) return refused("not_found");
  const rest = all.slice(at + 1).map((turn) => ({
    run_id: turn.runId,
    asked_at: turn.askedAt,
    question: turn.question,
    end: endOf(turn),
  }));
  return { result: { status: "conversation", ...firstOf(rest) } };
}

function deleteConversation(node: HostNode, id: string): Reply {
  try {
    node.deleteConversation(id);
    return { result: { status: "ack" } };
  } catch (error) {
    return refusalOf(error);
  }
}

/** The user is authenticated by the endpoint: whoever can open it is the user (ADR-0046). */
function changeMemory(change: () => void): Reply {
  try {
    change();
    return { result: { status: "ack" } };
  } catch (error) {
    if (codeOf(error) === "memory.not_found") return refused("not_found");
    if (codeOf(error) === "memory.full") return refused("not_pending", "memory.full");
    throw error;
  }
}

function listObjects(
  { registry }: HostNode,
  { kind, after }: Extract<LocalCall, { method: "object.list" }>["params"],
): Reply {
  const all = registry.inForce(kind).map(({ ref, object }) => {
    const { id, version, author, body } = object;
    return { ref, kind, id, version, author, body };
  });
  return { result: { status: "objects", ...page(all, after, ({ ref }) => ref) } };
}

/** The user is authenticated by the endpoint, as in `changeMemory`. `agreed` is the hash of what the user agreed to. */
function changeObject({ registry }: HostNode, change: ObjectChange, agreed?: string): Reply {
  try {
    if (agreed === undefined) return { result: previewChange(registry, change) };
    applyChange(registry, change, agreed);
    return { result: { status: "ack" } };
  } catch (error) {
    const code = codeOf(error);
    switch (code) {
      case "registry.not_found":
        return refused("not_found");
      case "registry.not_yours":
      case "registry.pack_owned":
        return refused("not_yours");
      case "registry.changed":
        return refused("changed");
      case "registry.invalid_object":
      case "registry.version_exists":
      case "registry.unsupported_kind":
        // What the check found, else what is wrong with the object as a whole.
        return refused("invalid_object", (error as RegistryError).issue ?? code);
      default:
        throw error;
    }
  }
}

const isoTime = (at: number) => new Date(at).toISOString();

function budgetOf(node: HostNode) {
  const budget = node.budget();
  if (!budget) return {};
  const { window, week } = budget;
  const resets_at = window.resetsAt === null ? null : isoTime(window.resetsAt);
  return {
    budget: {
      window: { limit_usd: window.limit, spent_usd: window.spent, resets_at },
      week: { limit_usd: week.limit, spent_usd: week.spent, resets_at: isoTime(week.resetsAt) },
    },
  };
}

async function status(node: HostNode): Promise<Reply> {
  const code = await node.launchFault();
  const { routing } = node;
  const { changedAt } = node.setups;
  const tiers = (["local", "small", "large"] as const).flatMap((tier) => {
    const { provider, models } = routing?.tiers[tier] ?? {};
    return provider && models ? [{ tier, provider, model: models.text }] : [];
  });
  return {
    result: {
      status: "host",
      host_version: HOST_VERSION,
      agents: code === undefined ? { status: "ready" } : { status: "unavailable", code },
      routing: routing ? { version: routing.version, status: routing.status, tiers } : null,
      ...budgetOf(node),
      ...(changedAt !== undefined && { setup_changed_at: isoTime(changedAt) }),
    },
  };
}

/** The user is authenticated by the endpoint, as in `changeMemory`, and agrees to the hash of a preview (ADR-0055). */
async function changeSetup(
  { fault }: HostNode,
  change: () => LocalResult | Promise<LocalResult>,
): Promise<Reply> {
  try {
    return { result: await change() };
  } catch (error) {
    // For example a full disk. The old setup is still there, or the next start finishes the new one.
    fault(error);
    return refused("unsupported");
  }
}

/** `stopping` is aborted when hostd is about to stop, for whatever reason. `stop` makes it stop. */
export function localHandler(
  node: HostNode,
  stopping: AbortSignal,
  stop: () => void,
): LocalHandler {
  return async (call: LocalCall, peer) => {
    if (stopping.aborted) return refused("stopping");
    switch (call.method) {
      case "ask":
        return ask(node, peer, call.params);
      case "run.cancel":
        return node.cancel(call.params.run_id)
          ? { result: { status: "ack" } }
          : refused("not_found");
      case "conversation.list":
        return listConversations(node, call.params.after);
      case "conversation.read":
        return readConversation(node, call.params);
      case "conversation.delete":
        return deleteConversation(node, call.params.conversation_id);
      case "surface.read": {
        const surface = readSurface(node.registry, node.store, call.params.id, Date.now());
        return typeof surface === "string" ? refused(surface) : { result: surface };
      }
      case "setup.read":
        return { result: node.setups.read() };
      case "setup.preview": {
        const { change } = call.params;
        return changeSetup(node, () => node.setups.preview(change));
      }
      case "setup.apply": {
        const { change, change_hash, key } = call.params;
        const secret = key === undefined ? undefined : redact(key);
        return changeSetup(node, () => node.setups.apply(change, change_hash, secret));
      }
      case "connector.list":
      case "connector.preview":
      case "connector.apply":
      case "connector.remove":
      case "connector.sign_in":
      case "connector.sign_in_wait":
        return refused("unsupported");
      case "status":
        return status(node);
      case "stop":
        return { result: { status: "ack" }, after: stop };
      case "approval.list":
        return listApprovals(node, call.params.after);
      case "approval.decide":
        return goOn(node, peer, (watcher) =>
          node.decide(call.params.approval_id, call.params.decision, watcher),
        );
      case "memory.list":
        return listMemory(node, call.params.after);
      case "memory.promote":
        return changeMemory(() => node.memory.promote(call.params.id));
      case "memory.discard":
        return changeMemory(() => node.memory.discard(call.params.id));
      case "object.list":
        return listObjects(node, call.params);
      case "object.preview":
        return changeObject(node, call.params.change);
      case "object.apply":
        return changeObject(node, call.params.change, call.params.change_hash);
      case "question.list":
        return listQuestions(node, call.params.after);
      case "question.answer":
        // The user is authenticated by the endpoint, and nothing from agentd gets here (C-09).
        return goOn(node, peer, (watcher) =>
          node.answer(call.params.question_id, call.params.answer, watcher),
        );
    }
  };
}
