/**
 * Plays one side of an IPC v1 contract cassette against whatever is on the other side
 * (docs/architecture/11-contracts.md). `FakeHost` serves agentd tests; `FakeAgent` drives a host, so that one
 * recording checks both.
 */
import { isDeepStrictEqual } from "node:util";
import {
  IpcAgentEvent,
  IpcAgentRequest,
  IpcCassette,
  IpcError,
  IpcHostEvent,
  IpcHostRequest,
  IpcResponse,
} from "@hn/spec-schema";
import { listFixtures, readFixtureJson } from "./fixtures";

export type Side = "host" | "agent";
export type Frame = Record<string, unknown>;
type Step = IpcCassette["frames"][number];

/** The other side did not do what the cassette says. The message lists every difference. */
export class CassetteMismatch extends Error {
  override readonly name = "CassetteMismatch";
}

/** Values that a side makes up as it runs, so they differ from the recorded ones. The other side sends them back. */
const MADE_BY: Record<Side, readonly string[]> = {
  host: ["handle", "run_id", "approval_id", "call_hash", "message"],
  agent: ["call_id", "state", "message"],
};
/** Two recorded values of these must also be two values in the replay. A resumed run gets a new handle (C-10). */
const DISTINCT: readonly string[] = ["handle", "run_id", "approval_id", "call_id"];
const PARTS = ["params", "result", "error"] as const;

/** The spec of a frame that has the shape which the cassette expects. */
function specOf(side: Side, frame: Frame) {
  if (frame.method === undefined) return frame.result === undefined ? IpcError : IpcResponse;
  if (frame.id === undefined) return side === "host" ? IpcHostEvent : IpcAgentEvent;
  return side === "host" ? IpcHostRequest : IpcAgentRequest;
}

const isObject = (value: unknown): value is Frame =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const show = (value: unknown): string =>
  value === undefined ? "nothing" : (JSON.stringify(value) ?? String(value));

/** One line for each value that differs. */
function differences(expected: unknown, actual: unknown, path = ""): string[] {
  if (isDeepStrictEqual(expected, actual)) return [];
  const both = [expected, actual];
  if (both.every(isObject) || both.every(Array.isArray)) {
    const [e, a] = both as [Frame, Frame];
    return [...new Set([...Object.keys(e), ...Object.keys(a)])].flatMap((key) =>
      differences(e[key], a[key], path === "" ? key : `${path}.${key}`),
    );
  }
  return [`${path || "frame"}: expected ${show(expected)}, got ${show(actual)}`];
}

export class CassettePlayer {
  readonly #side: Side;
  readonly #peer: Side;
  readonly #cassette: IpcCassette;
  readonly #send: (frame: Frame) => void;
  /** `<field> <recorded value>` to the value that the peer made. */
  readonly #made = new Map<string, unknown>();
  /** The peer's open requests: recorded id to the id that it used. */
  readonly #open = new Map<unknown, unknown>();
  #next = 0;
  #failure: CassetteMismatch | undefined;

  constructor(side: Side, cassette: IpcCassette, send: (frame: Frame) => void) {
    this.#side = side;
    this.#peer = side === "host" ? "agent" : "host";
    // A copy, so that nobody can change the recording during the replay.
    this.#cassette = structuredClone(IpcCassette.parse(cassette));
    this.#send = send;
  }

  /** The next frame that the other side should send, with the values that it made itself. Undefined if none is due. */
  get expected(): Frame | undefined {
    const next = this.#cassette.frames[this.#next];
    return next?.from === this.#peer ? this.#translate(next) : undefined;
  }

  /** Sends the first frames, if this side has them. */
  start(): void {
    this.#play();
  }

  /** Checks one frame from the other side, then sends what this side answers. Any mismatch ends the replay. */
  receive(frame: unknown): void {
    if (this.#failure) throw this.#failure;
    const next = this.#cassette.frames[this.#next];
    const lines =
      next?.from === this.#peer
        ? this.#check(next, frame)
        : [`nothing is due from the ${this.#peer}, got ${show(frame)}`];
    if (lines.length > 0) throw this.#fail(lines);
    this.#next++;
    this.#play();
  }

  /** Throws the first mismatch again, or says what is still missing. Call it at the end of every replay. */
  finish(): void {
    if (this.#failure) throw this.#failure;
    const next = this.#cassette.frames[this.#next];
    if (next)
      throw this.#fail([`the replay stopped here; the ${next.from} still has to send this`]);
  }

  #play(): void {
    for (;;) {
      const next = this.#cassette.frames[this.#next];
      if (this.#failure || next?.from !== this.#side) return;
      const frame = this.#translate(next);
      // Before sending, because the other side may answer at once.
      this.#next++;
      if (next.frame.method === undefined) this.#open.delete(next.frame.id);
      this.#send(frame);
    }
  }

  /** A copy of a recorded frame with the peer's values in place of the recorded ones. */
  #translate({ from, frame: recorded }: Step): Frame {
    const frame = structuredClone(recorded);
    for (const part of PARTS) {
      const fields = frame[part];
      if (!isObject(fields)) continue;
      for (const key of MADE_BY[this.#peer]) {
        const made = `${key} ${fields[key]}`;
        if (this.#made.has(made)) fields[key] = this.#made.get(made);
      }
    }
    // An answer to the peer's request goes to the id that the peer used.
    if (from === this.#side && frame.method === undefined && this.#open.has(frame.id)) {
      frame.id = this.#open.get(frame.id);
    }
    return frame;
  }

  #check(step: Step, actual: unknown): string[] {
    const recorded = step.frame;
    if (!isObject(actual)) return [`frame: expected an object, got ${show(actual)}`];
    const expected = this.#translate(step);
    const bind: [string, unknown][] = [];
    const lines: string[] = [];
    for (const part of PARTS) {
      const [want, got] = [recorded[part], actual[part]];
      const target = expected[part];
      if (!isObject(want) || !isObject(got) || !isObject(target)) continue;
      for (const key of MADE_BY[this.#peer]) {
        const made = `${key} ${want[key]}`;
        if (want[key] === undefined || got[key] === undefined || this.#made.has(made)) continue;
        if (DISTINCT.includes(key) && this.#isTaken(key, got[key])) {
          lines.push(`${part}.${key}: expected a new value, got ${show(got[key])} again`);
        }
        target[key] = got[key];
        // An error text is free each time.
        if (key !== "message") bind.push([made, got[key]]);
      }
    }
    const isRequest = recorded.method !== undefined && recorded.id !== undefined;
    if (isRequest && actual.id !== undefined) {
      if ([...this.#open.values()].includes(actual.id)) {
        lines.push(`id: expected a new id, but request ${show(actual.id)} is still open`);
      }
      expected.id = actual.id;
    }
    lines.push(...differences(expected, actual));
    // What the peer made itself has only its schema to match.
    const issues = specOf(this.#peer, recorded).safeParse(actual).error?.issues ?? [];
    if (lines.length === 0) {
      lines.push(...issues.map(({ path, message }) => `${path.join(".")}: ${message}`));
    }
    if (lines.length > 0) return lines;
    for (const [made, value] of bind) this.#made.set(made, structuredClone(value));
    if (isRequest) this.#open.set(recorded.id, actual.id);
    return [];
  }

  #isTaken(key: string, value: unknown): boolean {
    return [...this.#made].some(([made, v]) => made.startsWith(`${key} `) && v === value);
  }

  #fail(lines: readonly string[]): CassetteMismatch {
    const { description, frames } = this.#cassette;
    const at = Math.min(this.#next, frames.length - 1);
    const where =
      this.#next < frames.length
        ? `frame ${at + 1} of ${frames.length}, ${this.#name(at)} from the ${frames[at]?.from}`
        : `after the last of ${frames.length} frames`;
    this.#failure = new CassetteMismatch([`"${description}": ${where}`, ...lines].join("\n  "));
    return this.#failure;
  }

  /** The method, or the request that the frame answers. */
  #name(at: number): string {
    const { frames } = this.#cassette;
    const step = frames[at];
    if (step?.frame.method !== undefined) return String(step.frame.method);
    const request = frames
      .slice(0, at)
      .findLast(
        (f) =>
          f.from !== step?.from && f.frame.method !== undefined && f.frame.id === step?.frame.id,
      );
    return request ? `answer to ${request.frame.method}` : "error";
  }
}

/** The host side, for tests of agentd. */
export class FakeHost extends CassettePlayer {
  constructor(cassette: IpcCassette, send: (frame: Frame) => void) {
    super("host", cassette, send);
  }
}

/** The agent side, for contract tests of a host. */
export class FakeAgent extends CassettePlayer {
  constructor(cassette: IpcCassette, send: (frame: Frame) => void) {
    super("agent", cassette, send);
  }
}

const CASSETTES = "ipc-cassette/v1/valid";

/** Every valid cassette in specs/fixtures, by file name. A contract test runs all of them. */
export function ipcCassettes(): Record<string, IpcCassette> {
  return Object.fromEntries(
    listFixtures(CASSETTES).map((file) => [
      file,
      IpcCassette.parse(readFixtureJson(`${CASSETTES}/${file}`)),
    ]),
  );
}
