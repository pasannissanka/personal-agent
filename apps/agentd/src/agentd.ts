import type { Duplex } from "node:stream";
import { GatewayProvider, type ModelFetch, silenceSdk } from "@hn/llm";
import { HostConnection } from "./host-socket/index";
import { type Harness, RunTable } from "./loop/index";

/** Each run brings its own routing (ADR-0044). The provider refuses a draft (C-27). */
const gateway = (modelFetch: ModelFetch): Harness => ({
  llm: (routing) => new GatewayProvider({ fetch: modelFetch, routing }),
});

/**
 * Turns the SDK's tracing off (C-20) and serves the host. `connect` gives what the runs need; `modelFetch` is the only
 * way to a model.
 */
export function startAgentd(
  stream: Duplex,
  connect: (modelFetch: ModelFetch) => Harness = gateway,
): HostConnection {
  silenceSdk();
  const host = new HostConnection(stream, {
    // Neither is called before this function returns.
    request: (frame) => runs.request(frame),
    event: ({ params }) => runs.stop(params.handle, "expired"),
  });
  const runs = new RunTable(host, connect(host.modelFetch));
  return host;
}
