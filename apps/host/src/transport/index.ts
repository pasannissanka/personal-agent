/**
 * hostd module `transport`: the endpoint for programs of the user on this machine. Owning workstream: WS09.
 * Constraints: C-03, C-09, C-24, C-26. The relay comes in P3 (C-23).
 * Architecture: docs/architecture/01-trust-zones-and-processes.md, ADR-0046 (see CONSTRAINTS.md for rules).
 */
export { connectLocal, type LocalConnection } from "./client";
export { TransportError, type TransportErrorCode } from "./places";
export {
  type LocalCall,
  type LocalEndpoint,
  type LocalHandler,
  type LocalPeer,
  type LocalResult,
  listenLocal,
  type Notice,
  type Reply,
} from "./server";
