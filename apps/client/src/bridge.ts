/**
 * The way to hostd. In the desktop window the app has a command for the page, `hostd`, which sends on only requests
 * that are on its list (apps/desktop, src-tauri/src/hostd/bridge.rs). It checks both directions against the contract.
 */
import type { LocalEvent, LocalRequest, LocalResponse } from "@hn/spec-schema";

/** What the app lets pass. A longer list needs a change there first. */
export type Method =
  | "status"
  | "ask"
  | "run.cancel"
  | "approval.list"
  | "approval.decide"
  | "question.list"
  | "question.answer"
  | "conversation.list"
  | "conversation.read"
  | "conversation.delete"
  | "surface.read"
  | "memory.list"
  | "memory.promote"
  | "memory.discard"
  | "object.list";
type ParamsOf<M extends LocalRequest["method"]> = Extract<LocalRequest, { method: M }>["params"];
export type Result = LocalResponse["result"];

/** `running`, or why there is no connection (`Failure` in src-tauri/src/hostd/mod.rs). */
export type NodeState =
  | "running"
  | "not_running"
  | "starting"
  | "too_old"
  | "too_new"
  | "wrong_key"
  | "unsafe_directory"
  | "no_answer"
  | "bad_answer";

type OfEach<E> = E extends unknown ? Omit<E, "jsonrpc"> : never;
export type RunEvent = OfEach<LocalEvent>;

export type Notice =
  /** After any other state than `running`, events may be missing: read again what is on the screen. */
  | { kind: "node"; state: NodeState }
  /** An event can come before the answer that names its run. */
  | { kind: "run"; event: RunEvent };

export interface Bridge {
  /**
   * Resolves with every result of hostd, `refused` included. Rejects with a code as text: `invalid`, `too_large`,
   * `not_allowed` or `busy` when nothing was sent, `failed`, or a state. After `no_answer` hostd may have done it.
   */
  request<M extends Method>(method: M, params: ParamsOf<M>): Promise<Result>;
  /** Only the last one that listens hears anything. */
  listen(hear: (notice: Notice) => void): void;
  /** Shows the small window that changes the models, the key and the budgets. This page can tell it nothing (ADR-0055). */
  openSetup(): Promise<void>;
}

type SetupMethod = "setup.read" | "setup.preview" | "setup.apply";
/** The way to hostd of that small window. The app gives it to no other one (src-tauri/src/hostd/setup.rs). */
export interface SetupBridge {
  /** Resolves and rejects as `Bridge.request`. `setup.apply` can take minutes. */
  request<M extends SetupMethod>(method: M, params: ParamsOf<M>): Promise<Result>;
}

/** With these codes, and without a connection, hostd never got the request. After any other it may have the decision. */
export const NOT_SENT: ReadonlySet<unknown> = new Set([
  "invalid",
  "too_large",
  "not_allowed",
  "busy",
  "not_running",
  "starting",
  "too_old",
  "too_new",
  "wrong_key",
  "unsafe_directory",
]);

/** So long after the page has moved, a press may be meant for what stood there before. In milliseconds. */
export const SETTLE = 500;

/** What Tauri gives its pages. `@tauri-apps/api` is a wrapper around these two. */
interface Internals {
  invoke(command: string, args: Record<string, unknown>): Promise<unknown>;
  transformCallback(callback: (message: unknown) => void): number;
}
declare global {
  var __TAURI_INTERNALS__: Internals | undefined;
}

/** A channel of Tauri numbers its messages, because a long one can come after a later short one. */
function inOrder(hear: (notice: Notice) => void) {
  const early = new Map<number, Notice>();
  let next = 0;
  return (raw: unknown) => {
    // At the end of a channel comes one without a message.
    const { index, message } = raw as { index: number; message?: Notice };
    if (!message) return;
    early.set(index, message);
    for (let found = early.get(next); found; found = early.get(next)) {
      early.delete(next);
      next += 1;
      hear(found);
    }
  };
}

/** Undefined where no app is around the page, such as in a browser. */
export function findBridge(): Bridge | undefined {
  const app = globalThis.__TAURI_INTERNALS__;
  if (!app) return undefined;
  return {
    request: (method, params) =>
      app.invoke("hostd", { request: JSON.stringify({ method, params }) }) as Promise<Result>,
    listen(hear) {
      const events = `__CHANNEL__:${app.transformCallback(inOrder(hear))}`;
      // It fails only when the app has no such command, and then every request says so.
      app.invoke("hostd", { events }).catch(() => {});
    },
    openSetup: () => app.invoke("open_setup", {}) as Promise<void>,
  };
}

/** For the page of the small window. */
export function findSetup(): SetupBridge | undefined {
  const app = globalThis.__TAURI_INTERNALS__;
  if (!app) return undefined;
  return {
    request: (method, params) =>
      app.invoke("setup", { request: JSON.stringify({ method, params }) }) as Promise<Result>,
  };
}
