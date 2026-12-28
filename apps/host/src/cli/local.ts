/** What a local client can ask of a running hostd (ADR-0046). */
import pkg from "../../package.json";
import { parseProposal } from "../harness/proposals/index";
import {
  applyChange,
  type ObjectChange,
  previewChange,
  type RegistryError,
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
  const rest = after === undefined ? all : all.filter((item) => keyOf(item) > after);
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
function follow(peer: LocalPeer) {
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
  const started = (run_id: string): Reply => ({
    result: { status: "started", run_id },
    after: () => {
      show = (tell) => {
        for (const notice of tell(run_id)) peer.send(notice);
      };
      for (const tell of early) show(tell);
    },
  });
  return { watcher, started };
}

/** The answer to a request that the node refused. Any other error is one of hostd. */
function refusalOf(error: unknown): Reply {
  const code = codeOf(error);
  if (code === undefined) throw error;
  const known = REFUSALS[code];
  return known ? refused(known) : refused("agents_unavailable", launchCodeOf(error));
}

async function ask(node: HostNode, peer: LocalPeer, text: string, typed: boolean): Promise<Reply> {
  const accepted = Promise.withResolvers<string>();
  const { watcher, started } = follow(peer);
  try {
    const over = node.ask(text, { typed, onStarted: accepted.resolve, ...watcher });
    const runId = await Promise.race([accepted.promise, over.then(() => undefined)]);
    // Undefined when hostd stopped while agentd started. The run goes on without the client.
    return runId === undefined ? refused("stopping") : started(runId);
  } catch (error) {
    return refusalOf(error);
  }
}

/** Gives the node the user's word on a call or a question. Its run goes on, and the client hears of it. */
async function goOn(peer: LocalPeer, give: (watcher: Watcher) => Promise<string>): Promise<Reply> {
  const { watcher, started } = follow(peer);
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
    },
  };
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
        // None is kept yet (WS02-P4-07), and a fresh start must not look like going on.
        if (call.params.conversation_id !== undefined) return refused("not_found");
        return ask(node, peer, call.params.text, call.params.typed);
      case "run.cancel":
        return node.cancel(call.params.run_id)
          ? { result: { status: "ack" } }
          : refused("not_found");
      case "conversation.list":
        return { result: { status: "conversations", items: [], more: false } };
      case "conversation.read":
      case "conversation.delete":
        return refused("not_found");
      case "status":
        return status(node);
      case "stop":
        return { result: { status: "ack" }, after: stop };
      case "approval.list":
        return listApprovals(node, call.params.after);
      case "approval.decide":
        return goOn(peer, (watcher) =>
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
        return goOn(peer, (watcher) =>
          node.answer(call.params.question_id, call.params.answer, watcher),
        );
    }
  };
}
