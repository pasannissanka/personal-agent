import type { Duplex } from "node:stream";
import { silenceSdk } from "@hn/llm";
import { HostConnection, HostSocketError } from "./host-socket/index";

/**
 * Turns the SDK's tracing off (C-20) and serves the host. There is no loop yet (WS04-P1-03), so every run request is
 * answered with IPC_UNKNOWN_METHOD.
 */
export function startAgentd(stream: Duplex): HostConnection {
  silenceSdk();
  return new HostConnection(stream, {
    request: () => {
      throw new HostSocketError("host.unknown_method");
    },
    event: () => {},
  });
}
