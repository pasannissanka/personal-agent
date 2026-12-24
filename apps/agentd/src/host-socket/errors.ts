export type HostSocketErrorCode =
  /** The host closed the socket, or it broke. */
  | "host.closed"
  | "host.frame_too_long"
  /** Not UTF-8 JSON, not a frame of the host's direction, or an answer to nothing. */
  | "host.bad_frame"
  /** The host answered a call with a protocol error. */
  | "host.protocol_error"
  /** A model answer broke off after it had begun. */
  | "host.answer_cut"
  /** An event handler of agentd failed: a bug on this side. */
  | "host.handler_failed"
  /** Thrown by a request handler: this agentd does not know the method. */
  | "host.unknown_method";

/** The message is the code alone: a frame can hold user content (C-26). */
export class HostSocketError extends Error {
  override readonly name = "HostSocketError";
  readonly code: HostSocketErrorCode;

  constructor(code: HostSocketErrorCode) {
    super(code);
    this.code = code;
  }
}
