/** The conversations that hostd keeps, for the user to find, open and delete. One is deleted at a time. */
import { type Bridge, NOT_SENT, type Notice, type Result, SETTLE } from "../bridge";
import { all } from "../lists";
import { DELETED, type Say } from "./words";

export type Conversation = Extract<Result, { status: "conversations" }>["items"][number];
export interface Entry {
  conversation: Conversation;
  /** `asking`: the user has chosen Delete and not agreed yet. `gone`: hostd shows it no more. */
  state: "there" | "asking" | "deleting" | "gone";
  says?: Say | undefined;
}
export interface PastState {
  /** The one with the latest question first. What was deleted keeps its place until the user leaves. */
  entries?: readonly Entry[] | undefined;
  /** The last try to read them failed. */
  isOld: boolean;
}

const TRY_AGAIN = 5_000;

export class Past {
  #state: PastState = { isOld: false };
  readonly #bridge: Bridge;
  /** Called with the id of one that hostd shows no more. */
  readonly #onGone: (id: string) => void;
  readonly #listeners = new Set<() => void>();
  #isShown = false;
  #isReading = false;
  #isAsked = false;
  #movedAt = 0;
  /** Counts the changes, after which an earlier list says nothing any more. */
  #turn = 0;
  #timer: ReturnType<typeof setTimeout> | undefined;

  constructor(bridge: Bridge, onGone: (id: string) => void) {
    this.#bridge = bridge;
    this.#onGone = onGone;
  }

  readonly snapshot = () => this.#state;
  readonly subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => void this.#listeners.delete(listener);
  };

  hear(notice: Notice): void {
    if (notice.kind === "node") {
      // The notice about the node comes or goes.
      this.#movedAt = performance.now();
      if (notice.state !== "running") return;
    } else if (notice.event.method === "run.progress") return;
    void this.look();
  }

  close(): void {
    this.#isShown = false;
    clearTimeout(this.#timer);
  }

  /** The user looks at the list. Gives back what to do when they leave. */
  show(): () => void {
    this.#isShown = true;
    this.#movedAt = performance.now();
    const look = () => void this.look();
    // A terminal may have changed something meanwhile.
    window.addEventListener("focus", look);
    look();
    return () => {
      this.close();
      window.removeEventListener("focus", look);
      const left = this.#state.entries?.filter(({ state }) => state !== "gone");
      this.#set({
        entries: left?.map((entry) =>
          entry.state === "deleting"
            ? entry
            : { conversation: entry.conversation, state: "there" as const },
        ),
      });
    };
  }

  /** Reads the list, when the user looks at it. */
  async look(): Promise<void> {
    this.#isAsked = true;
    if (this.#isReading) return;
    this.#isReading = true;
    // Again when something has happened since, because that answer may be from before.
    while (this.#isAsked && this.#isShown) {
      this.#isAsked = false;
      const turn = this.#turn;
      try {
        const items = await all(async (from) => {
          const page = await this.#bridge.request("conversation.list", from);
          // `not_found` when the last one of the page before was deleted meanwhile.
          if (page.status !== "conversations") throw "failed";
          return page;
        });
        const gone = await this.#goneFrom(items);
        if (turn === this.#turn) this.#take(items, gone);
      } catch {
        this.#set({ isOld: true });
      }
    }
    this.#isReading = false;
    clearTimeout(this.#timer);
    if (this.#isShown && this.#state.isOld) {
      this.#timer = setTimeout(() => void this.look(), TRY_AGAIN);
    }
  }

  /** Nothing has just moved under the pointer. */
  isSettled = () => performance.now() - this.#movedAt >= SETTLE;

  /** The user wants to delete this one, and is asked first. */
  askToDelete(id: string): void {
    if (this.isSettled() && this.#find(id)?.state === "there") {
      this.#change(id, { state: "asking", says: undefined });
    }
  }
  keep(id: string): void {
    if (this.#find(id)?.state === "asking") this.#change(id, { state: "there" });
  }

  /** Only a press of the user comes here, after the question. */
  async delete(id: string): Promise<void> {
    if (this.#find(id)?.state !== "asking" || !this.isSettled()) return;
    if (this.#state.entries?.some(({ state }) => state === "deleting")) return;
    this.#turn += 1;
    this.#change(id, { state: "deleting" });
    let done: Partial<Entry>;
    try {
      const result = await this.#bridge.request("conversation.delete", { conversation_id: id });
      if (result.status === "ack") done = { state: "gone", says: DELETED.done };
      else if (result.status !== "refused") throw "failed";
      else if (result.code === "not_found") done = { state: "gone", says: DELETED.gone };
      else if (result.code === "busy") done = { state: "there", says: DELETED.busy };
      else done = { state: "there", says: DELETED.refused(result.code) };
    } catch (code) {
      // The next list tells which it is.
      done = { state: "there", says: NOT_SENT.has(code) ? DELETED.notSent : DELETED.unsure };
    }
    this.#turn += 1;
    this.#change(id, done);
    if (done.state === "gone") this.#onGone(id);
    await this.look();
  }

  /**
   * Those that hostd has no more. One that gets a question while the pages are read moves to the top, and can be
   * missing from all of them, so hostd is asked about each that is missing.
   */
  async #goneFrom(items: readonly Conversation[]): Promise<ReadonlySet<string>> {
    const listed = new Set(items.map(({ id }) => id));
    const gone = new Set<string>();
    for (const { conversation, state } of this.#state.entries ?? []) {
      const { id } = conversation;
      if (listed.has(id) || state === "gone" || state === "deleting") continue;
      const page = await this.#bridge.request("conversation.read", { conversation_id: id });
      if (page.status === "refused" && page.code === "not_found") gone.add(id);
    }
    return gone;
  }

  #take(listed: readonly Conversation[], gone: ReadonlySet<string>): void {
    // One that moved can also be on two pages.
    const items = [...new Map(listed.map((item) => [item.id, item])).values()];
    const before = this.#state.entries ?? [];
    const known = new Map(before.map((entry) => [entry.conversation.id, entry]));
    const now = new Set(items.map(({ id }) => id));
    const entries = items.map((conversation): Entry => {
      const entry = known.get(conversation.id);
      if (!entry || entry.state === "gone") return { conversation, state: "there" };
      const isSame = JSON.stringify(entry.conversation) === JSON.stringify(conversation);
      return isSame ? entry : { ...entry, conversation };
    });
    // Each that is missing goes back to where it stood.
    for (const [at, entry] of before.entries()) {
      if (now.has(entry.conversation.id)) continue;
      const isNews = gone.has(entry.conversation.id);
      const kept = isNews ? { ...entry, state: "gone" as const, says: DELETED.gone } : entry;
      entries.splice(Math.min(at, entries.length), 0, kept);
      if (isNews) this.#onGone(entry.conversation.id);
    }
    const isSame = entries.length === before.length && entries.every((e, n) => e === before[n]);
    if (!isSame || !this.#state.entries) this.#set({ entries, isOld: false });
    else if (this.#state.isOld) this.#set({ isOld: false });
  }

  #find = (id: string) => this.#state.entries?.find(({ conversation }) => conversation.id === id);

  #change(id: string, change: Partial<Entry>): void {
    this.#set({
      entries: this.#state.entries?.map((entry) =>
        entry.conversation.id === id ? { ...entry, ...change } : entry,
      ),
    });
  }

  #set(change: Partial<PastState>): void {
    if (change.entries || (change.isOld ?? this.#state.isOld) !== this.#state.isOld) {
      this.#movedAt = performance.now();
    }
    this.#state = { ...this.#state, ...change };
    for (const listener of this.#listeners) listener();
  }
}
