/** What a local client can ask of a running hostd (ADR-0046). Approvals and memory come with WS02-P2-02. */
import pkg from "../../package.json";
import type { LocalCall, LocalHandler, LocalPeer, LocalResult, Reply } from "../transport/index";
import { type Answer, codeOf, type HostNode, type Step } from "./node";

export const HOST_VERSION = pkg.version;

type Refusal = Extract<LocalResult, { status: "refused" }>;
const REFUSALS: Readonly<Record<string, Refusal["code"]>> = {
  "cli.busy": "busy",
  "cli.no_routing": "no_routing",
  "cli.no_agent": "no_agent",
};
const refused = (code: Refusal["code"], detail?: string): Reply => ({
  result: { status: "refused", code, ...(detail !== undefined && { detail }) },
});

/** The contract has room for 64 characters of a code. agentd can send more. */
const short = (code: string) => (code.length <= 64 ? code : "run.failed");

function tell(peer: LocalPeer, run_id: string, answer: Answer): void {
  if (answer.outcome === "paused") {
    peer.send({ method: "run.paused", params: { run_id, approvals: answer.approvals } });
    return;
  }
  const { outcome } = answer;
  const end =
    outcome === "completed"
      ? { outcome, ...(answer.text !== "" && { text: answer.text }) }
      : outcome === "failed"
        ? { outcome, code: short(answer.code) }
        : { outcome };
  peer.send({ method: "run.ended", params: { run_id, end } });
}

async function ask(node: HostNode, peer: LocalPeer, text: string, typed: boolean): Promise<Reply> {
  const started = Promise.withResolvers<string>();
  /** What came before the client knows the run. */
  const early: Step[] = [];
  let show = (step: Step): void => {
    early.push(step);
  };
  const over = node.ask(text, { typed, onStarted: started.resolve, onStep: (step) => show(step) });
  let runId: string | undefined;
  try {
    runId = await Promise.race([started.promise, over.then(() => undefined)]);
  } catch (error) {
    const code = codeOf(error);
    if (code === undefined) throw error;
    const known = REFUSALS[code];
    return known ? refused(known) : refused("agents_unavailable", code);
  }
  // hostd stopped while agentd started.
  if (runId === undefined) return refused("stopping");
  const run_id = runId;
  return {
    result: { status: "started", run_id },
    // The run goes on without the client. Only then does nobody hear of its end.
    after: () => {
      show = (step) => peer.send({ method: "run.progress", params: { run_id, ...step } });
      for (const step of early) show(step);
      void over.then(
        (answer) => tell(peer, run_id, answer),
        (e) => tell(peer, run_id, { outcome: "failed", code: codeOf(e) ?? "host.internal" }),
      );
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
        return ask(node, peer, call.params.text, call.params.typed);
      case "run.cancel":
        return node.cancel(call.params.run_id)
          ? { result: { status: "ack" } }
          : refused("not_found");
      case "status":
        return status(node);
      case "stop":
        return { result: { status: "ack" }, after: stop };
      default:
        throw new Error("not built yet");
    }
  };
}
