import type { Duplex } from "node:stream";
import { type ModelFetch, silenceSdk } from "@hn/llm";
import { HostConnection, HostSocketError } from "./host-socket/index";
import { type Harness, RunTable } from "./loop/index";

/**
 * Turns the SDK's tracing off (C-20) and serves the host. `connect` gives what the runs need; `modelFetch` is the only
 * way to a model. Without it every run request is answered with IPC_UNKNOWN_METHOD.
 */
export function startAgentd(
  stream: Duplex,
  connect?: (modelFetch: ModelFetch) => Harness,
): HostConnection {
  silenceSdk();
  let runs: RunTable | undefined;
  const host = new HostConnection(stream, {
    request: (frame) => {
      if (!runs) throw new HostSocketError("host.unknown_method");
      runs.request(frame);
    },
    event: ({ params }) => runs?.stop(params.handle, "expired"),
  });
  if (connect) runs = new RunTable(host, connect(host.modelFetch));
  return host;
}
