/**
 * What the node says about itself: its state, the notes of the agents, the agents and the rules. The page changes only
 * notes, one at a time, and only after the user has read the whole note (C-19).
 */
import type { Say } from "../ask/words";
import { type Bridge, NOT_SENT, type Notice, type Result, SETTLE } from "../bridge";
import { all } from "../lists";
import { SAID, whyNotChanged } from "./words";

export type Host = Extract<Result, { status: "host" }>;
export type Note = Extract<Result, { status: "memory" }>["items"][number];
export type LocalObject = Extract<Result, { status: "objects" }>["items"][number];
export type Change = "promote" | "discard";

export interface Entry {
  /** hostd never changes the text of a note, so its id stands for the whole of it. */
  note: Note;
  /** `asking`: the user has chosen Discard and not agreed yet. `gone`: hostd has it no more. */
  state: "there" | "asking" | "changing" | "gone";
  says?: Say | undefined;
}
export interface FactsState {
  host?: Host | undefined;
  /** In the order in which they were written. What has been on the screen stays until the user leaves. */
  notes?: readonly Entry[] | undefined;
  agents?: readonly LocalObject[] | undefined;
  rules?: readonly LocalObject[] | undefined;
  /** When all of it was read last. */
  readAt?: number | undefined;
  /** The last try did not give all of it. */
  isOld: boolean;
}

/** hostd starts an agent to know whether it can, so it is not asked all the time. */
const LOOK_AGAIN = 30_000;
const TRY_AGAIN = 5_000;

export class Facts {
  #state: FactsState = { isOld: false };
  readonly #bridge: Bridge;
  readonly #listeners = new Set<() => void>();
  #isUp = false;
  #isShown = false;
  #isReading = false;
  #isAsked = false;
  /** Else an event reads all but the state of the node, for which hostd starts an agent. */
  #isHostAsked = false;
  #movedAt = 0;
  /** Counts the changes, after which an earlier list says nothing any more. */
  #turn = 0;
  #timer: ReturnType<typeof setTimeout> | undefined;

  constructor(bridge: Bridge) {
    this.#bridge = bridge;
  }

  readonly snapshot = () => this.#state;
  readonly subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => void this.#listeners.delete(listener);
  };

  hear(notice: Notice): void {
    if (notice.kind === "node") {
      this.#isUp = notice.state === "running";
      this.#isHostAsked = true;
      // The notice about the node comes or goes.
      this.#movedAt = performance.now();
      if (!this.#isUp) this.#set({ isOld: true });
    } else if (notice.event.method === "run.progress") return;
    void this.look();
  }

  close(): void {
    this.#isUp = false;
    clearTimeout(this.#timer);
  }

  /** The user looks at the screen. Gives back what to do when they leave. */
  show(): () => void {
    this.#isShown = true;
    this.#movedAt = performance.now();
    const look = () => {
      this.#isHostAsked = true;
      void this.look();
    };
    window.addEventListener("focus", look);
    look();
    return () => {
      this.#isShown = false;
      clearTimeout(this.#timer);
      window.removeEventListener("focus", look);
      const left = this.#state.notes?.filter(({ state }) => state !== "gone");
      this.#set({
        notes: left?.map((entry) =>
          entry.state === "changing" ? entry : { note: entry.note, state: "there" },
        ),
      });
    };
  }

  /** Nothing is read while another place is open: `show` reads it. */
  async look(): Promise<void> {
    this.#isAsked = true;
    if (this.#isReading) return;
    this.#isReading = true;
    let isDone = true;
    // Again when something has happened since, because that answer may be from before.
    while (this.#isAsked && this.#isUp && this.#isShown) {
      this.#isAsked = false;
      isDone = await this.#read();
    }
    this.#isReading = false;
    clearTimeout(this.#timer);
    if (!this.#isUp || !this.#isShown) return;
    this.#timer = setTimeout(() => void this.look(), isDone ? LOOK_AGAIN : TRY_AGAIN);
  }

  /** One after the other, because each answer can be long. Whether all of it came. */
  async #read(): Promise<boolean> {
    const at = Date.now();
    try {
      await this.#readNotes();
      this.#set({ agents: await this.#objects("agent") });
      this.#set({ rules: await this.#objects("permission") });
      const { isOld, readAt = 0 } = this.#state;
      if (!this.#isHostAsked && !isOld && at - readAt < LOOK_AGAIN) return true;
      this.#isHostAsked = false;
      // Last, because it can take some seconds.
      const host = await this.#bridge.request("status", {});
      if (host.status !== "host") throw "failed";
      this.#set({ host, readAt: at, isOld: !this.#isUp });
      return true;
    } catch {
      this.#set({ isOld: true });
      return false;
    }
  }

  async #readNotes(): Promise<void> {
    const turn = this.#turn;
    const notes = await all(async (from) => {
      const page = await this.#bridge.request("memory.list", from);
      if (page.status !== "memory") throw "failed";
      return page;
    });
    if (turn === this.#turn) this.#take(notes);
  }

  #objects(kind: LocalObject["kind"]): Promise<LocalObject[]> {
    return all(
      async (from) => {
        const page = await this.#bridge.request("object.list", { kind, ...from });
        if (page.status !== "objects") throw "failed";
        return page;
      },
      ({ ref }) => ref,
    );
  }

  /** The user wants to discard this note, and is asked first. */
  askToDiscard(id: string): void {
    if (this.#isSettled() && this.#find(id)?.state === "there") {
      this.#change(id, { state: "asking", says: undefined });
    }
  }
  keep(id: string): void {
    if (this.#find(id)?.state === "asking") this.#change(id, { state: "there" });
  }

  promote = (id: string): Promise<void> => this.#send(id, "promote", "there");
  discard = (id: string): Promise<void> => this.#send(id, "discard", "asking");

  /** Only a press of the user comes here. */
  async #send(id: string, change: Change, from: Entry["state"]): Promise<void> {
    const entry = this.#find(id);
    if (entry?.state !== from || !this.#isSettled()) return;
    if (this.#state.notes?.some(({ state }) => state === "changing")) return;
    if (change === "promote" && entry.note.state !== "candidate") return;
    this.#turn += 1;
    this.#change(id, { state: "changing", says: undefined });
    let done: Partial<Entry>;
    try {
      const result = await this.#bridge.request(`memory.${change}`, { id });
      if (result.status === "ack") {
        done =
          change === "promote"
            ? { state: "there", note: { ...entry.note, state: "active" }, says: SAID.promoted }
            : { state: "gone", says: SAID.discarded };
      } else if (result.status !== "refused") throw "failed";
      // hostd also says so of a note that is in use already. The next list tells which it is.
      else if (result.code === "not_found" && change === "promote") {
        done = { state: "there", says: SAID.changed };
      } else if (result.code === "not_found") done = { state: "gone", says: SAID.gone };
      else done = { state: "there", says: whyNotChanged(result) };
    } catch (code) {
      // The list tells which it is, as soon as it can be read.
      done = { state: "there", says: NOT_SENT.has(code) ? SAID.notSent : SAID.unsure };
    }
    this.#turn += 1;
    this.#change(id, done);
    await this.look();
  }

  #take(notes: readonly Note[]): void {
    const now = new Map(notes.map((note) => [note.id, note]));
    const entries = (this.#state.notes ?? []).map((entry): Entry => {
      const note = now.get(entry.note.id);
      now.delete(entry.note.id);
      if (entry.state === "gone" || entry.state === "changing") return entry;
      if (!note) return { ...entry, state: "gone", says: SAID.gone };
      return note.state === entry.note.state ? entry : { ...entry, note };
    });
    for (const note of now.values()) entries.push({ note, state: "there" });
    const { notes: before } = this.#state;
    const isSame = entries.length === before?.length && entries.every((e, n) => e === before[n]);
    if (!isSame) this.#set({ notes: entries });
  }

  #isSettled = () => performance.now() - this.#movedAt >= SETTLE;
  #find = (id: string) => this.#state.notes?.find(({ note }) => note.id === id);

  #change(id: string, change: Partial<Entry>): void {
    this.#set({
      notes: this.#state.notes?.map((entry) =>
        entry.note.id === id ? { ...entry, ...change } : entry,
      ),
    });
  }

  #set(change: Partial<FactsState>): void {
    const { host, isOld } = this.#state;
    // Both stand above the notes, and move them.
    const isOther = JSON.stringify(change.host ?? host) !== JSON.stringify(host);
    const isFlipped = (change.isOld ?? isOld) !== isOld;
    if (change.notes || isOther || isFlipped) this.#movedAt = performance.now();
    this.#state = { ...this.#state, ...change };
    for (const listener of this.#listeners) listener();
  }
}
