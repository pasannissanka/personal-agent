/**
 * The calls that wait for the user's yes or no. They come from hostd and nowhere else, and each is decided alone
 * (C-13). What has been on the screen keeps its place until the user leaves, so that nothing moves under the pointer.
 */

import type { Say } from "../ask/words";
import type { Bridge, Notice, Result } from "../bridge";
import { all } from "../lists";
import { maybe, probably, SAID, whyNotDecided } from "./words";

export type Approval = Extract<Result, { status: "approvals" }>["items"][number];
export type Decision = "approved" | "rejected";

export interface Entry {
  approval: Approval;
  /** `kept`: hostd has the decision and no agent took it. `over`: nothing is left to decide. */
  state: "waits" | "deciding" | "kept" | "over";
  decision?: Decision | undefined;
  says?: Say | undefined;
  /** The decision that hostd may have. Only a list in which the call still waits ends the doubt. */
  unsure?: Decision | undefined;
}
export interface DeskState {
  isRead: boolean;
  /** In the order in which they came. */
  entries: readonly Entry[];
}

const LOOK_AGAIN = 5_000;
/** The number beside the name of the screen may be a little old. */
const LOOK_AWAY = 15_000;
/** So long after the page has moved, a press may be meant for what stood there before. */
export const SETTLE = 500;

/** With these codes, and without a connection, hostd never got the request. After any other it may have the decision. */
const NOT_SENT: ReadonlySet<unknown> = new Set([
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

const isOpen = ({ state }: Entry) => state === "waits" || state === "deciding";
export const waiting = ({ entries }: DeskState) => entries.filter(isOpen).length;

export class Desk {
  #state: DeskState = { isRead: false, entries: [] };
  readonly #bridge: Bridge;
  /** Called with the conversation that goes on after a decision. */
  readonly #onGoesOn: (conversation: string | undefined) => void;
  readonly #listeners = new Set<() => void>();
  #isUp = false;
  #isShown = false;
  #movedAt = 0;
  /** Counts the decisions, after which an earlier list says nothing any more. */
  #turn = 0;
  #timer: ReturnType<typeof setTimeout> | undefined;

  constructor(bridge: Bridge, onGoesOn: (conversation: string | undefined) => void) {
    this.#bridge = bridge;
    this.#onGoesOn = onGoesOn;
  }

  readonly snapshot = () => this.#state;
  readonly subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => void this.#listeners.delete(listener);
  };

  hear(notice: Notice): void {
    if (notice.kind === "node") {
      const wasUp = this.#isUp;
      this.#isUp = notice.state === "running";
      // A hostd that starts goes on with the decisions that it has.
      if (this.#isUp && !wasUp) {
        this.#set(
          this.#state.entries.map((entry) =>
            entry.state === "kept" ? { ...entry, says: SAID.restarted } : entry,
          ),
        );
      }
      // The notice about the node comes or goes.
      this.#movedAt = performance.now();
      if (this.#isUp) void this.look();
      else clearTimeout(this.#timer);
    } else if (notice.event.method !== "run.progress") void this.look();
  }

  close(): void {
    this.#isUp = false;
    clearTimeout(this.#timer);
  }

  /** The user looks at the screen. Gives back what to do when they leave. */
  show(): () => void {
    this.#isShown = true;
    this.#movedAt = performance.now();
    void this.look();
    return () => {
      this.#isShown = false;
      this.#set(this.#state.entries.filter(({ state }) => state !== "over"));
    };
  }

  async look(): Promise<void> {
    clearTimeout(this.#timer);
    if (!this.#isUp) return;
    const turn = this.#turn;
    try {
      const items = await this.#read();
      if (turn === this.#turn) this.#take(items);
    } catch {
      // Most often the notice about the node says why. The next look comes by itself.
    }
    clearTimeout(this.#timer);
    if (this.#isUp) {
      const next = this.#isShown ? LOOK_AGAIN : LOOK_AWAY;
      this.#timer = setTimeout(() => void this.look(), next);
    }
  }

  /** Only a press of the user comes here. */
  async decide(id: string, decision: Decision): Promise<void> {
    const entry = this.#find(id);
    const isAgain = entry?.state === "kept" && entry.decision === decision;
    if (!entry || !(entry.state === "waits" || isAgain)) return;
    if (this.#state.entries.some(({ state }) => state === "deciding")) return;
    if (performance.now() - this.#movedAt < SETTLE) return;
    this.#turn += 1;
    this.#change(id, { state: "deciding", decision, says: undefined });
    const { approval } = entry;
    // Such a call may be gone because hostd has a decision from here.
    const gone = isAgain ? SAID.taken : entry.unsure ? probably(entry.unsure) : SAID.gone;
    let mayHave = (_code: unknown) => entry.unsure;
    let goesOn: { conversation: string | undefined } | undefined;
    try {
      // The yes is for what the user has read, and not for what became of it since.
      const now = isAgain ? approval : (await this.#read()).find((one) => one.id === id);
      if (!now) this.#change(id, { state: "over", says: gone });
      else if (decision === "approved" && JSON.stringify(now) !== JSON.stringify(approval)) {
        this.#change(id, { approval: now, state: "waits", says: SAID.changed, unsure: undefined });
      } else {
        mayHave = (code) => (NOT_SENT.has(code) ? undefined : decision);
        const result = await this.#bridge.request("approval.decide", {
          approval_id: id,
          decision,
        });
        if (result.status === "started") {
          const isStale = approval.args.is_stale === true && approval.tool === "propose";
          const yes = isStale ? SAID.staleYes : SAID.yes;
          this.#change(id, { state: "over", says: decision === "approved" ? yes : SAID.no });
          goesOn = { conversation: result.conversation_id };
        } else if (result.status !== "refused") throw "failed";
        else if (result.code === "agents_unavailable") {
          this.#change(id, { state: "kept", says: SAID.kept });
        } else if (result.code === "not_pending" || result.code === "not_found") {
          this.#change(id, { state: "over", says: gone });
        } else if (result.code === "stopping" && !isAgain) {
          // It says so before it takes a decision, and after.
          this.#change(id, { state: "waits", says: maybe(decision), unsure: decision });
        } else {
          const state = isAgain ? "kept" : "waits";
          const says = isAgain ? SAID.kept : whyNotDecided(result);
          this.#change(id, { state, says, unsure: undefined });
        }
      }
    } catch (code) {
      await this.#afterFailure(id, isAgain, mayHave(code));
    }
    this.#turn += 1;
    if (goesOn) this.#onGoesOn(goesOn.conversation);
    await this.look();
  }

  /** `sent`: the decision that hostd may have. Its list says whether the call still waits. */
  async #afterFailure(id: string, wasKept: boolean, sent: Decision | undefined): Promise<void> {
    if (wasKept) return this.#change(id, { state: "kept", says: SAID.kept });
    if (!sent) return this.#change(id, { state: "waits", says: SAID.notSent, unsure: undefined });
    const items = await this.#read().catch(() => undefined);
    const waits = items?.some((one) => one.id === id) ?? true;
    // Without a list it stays here, and the next look finds out.
    const says = items ? (waits ? SAID.notHeard : probably(sent)) : maybe(sent);
    this.#change(id, { state: waits ? "waits" : "over", says, unsure: items ? undefined : sent });
  }

  #read(): Promise<Approval[]> {
    return all(async (from) => {
      const page = await this.#bridge.request("approval.list", from);
      if (page.status !== "approvals") throw "failed";
      return page;
    });
  }

  #take(items: readonly Approval[]): void {
    const now = new Map(items.map((approval) => [approval.id, approval]));
    const entries = this.#state.entries.map((entry): Entry => {
      const approval = now.get(entry.approval.id);
      now.delete(entry.approval.id);
      // hostd says the same when it could not store the decision.
      if (entry.state === "kept" && approval) {
        return { approval, state: "waits", says: SAID.notHeard };
      }
      if (entry.state !== "waits") return entry;
      if (!approval) {
        return { ...entry, state: "over", says: entry.unsure ? probably(entry.unsure) : SAID.gone };
      }
      const isSame = JSON.stringify(approval) === JSON.stringify(entry.approval);
      // It still waits, so hostd has no decision.
      if (isSame && !entry.unsure) return entry;
      if (isSame) return { approval, state: "waits", says: SAID.notHeard };
      return { approval, state: "waits", says: this.#isShown ? SAID.changed : undefined };
    });
    for (const approval of now.values()) entries.push({ approval, state: "waits" });
    const kept = this.#isShown ? entries : entries.filter(({ state }) => state !== "over");
    const { isRead, entries: before } = this.#state;
    const isSame = kept.length === before.length && kept.every((entry, n) => entry === before[n]);
    if (isRead && isSame) return;
    this.#movedAt = performance.now();
    this.#set(kept, true);
  }

  #find = (id: string) => this.#state.entries.find(({ approval }) => approval.id === id);

  #change(id: string, change: Partial<Entry>): void {
    this.#movedAt = performance.now();
    this.#set(
      this.#state.entries.map((entry) =>
        entry.approval.id === id ? { ...entry, ...change } : entry,
      ),
    );
  }

  #set(entries: readonly Entry[], isRead = this.#state.isRead): void {
    this.#state = { isRead, entries };
    for (const listener of this.#listeners) listener();
  }
}
