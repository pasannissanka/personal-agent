/** The Today surface as hostd gave it last. The page only reads it: records change through a Proposal and its approval. */
import type { Say } from "../ask/words";
import type { Bridge, Notice, Result } from "../bridge";

export type SurfaceAnswer = Extract<Result, { status: "surface" }>;

export interface DayState {
  seen?: { answer: SurfaceAnswer; at: number } | undefined;
  /** hostd may have something newer: it is away, or could not give it. */
  isOld: boolean;
  says?: Say | undefined;
}

const TODAY = "today";
const TRY_AGAIN = 5_000;
/** What hostd refuses does not pass so soon, and it does the work each time. */
const REFUSED = 60_000;
/** A computer that slept, or whose clock was set, notices a new day this late. */
const CLOCK_CHECK = 60_000;

const TOO_LARGE: Say = [
  "There is too much for one page",
  "Your node cannot give all of today at once. Ask can still tell you about a part of it.",
];
const NOT_FOUND: Say = [
  "Your node has no page for today",
  "In the menu of the tray icon, choose Stop and then Start. If this stays, install Home Node again.",
];
const FAILED: Say = ["Today could not be read", "The app tries again by itself."];

const untilMidnight = (now: number) => new Date(now).setHours(24, 0, 0, 0) - now;
const isSameDay = (a: number, b: number) =>
  new Date(a).toDateString() === new Date(b).toDateString();

export class Day {
  #state: DayState = { isOld: false };
  readonly #bridge: Bridge;
  readonly #listeners = new Set<() => void>();
  #isUp = false;
  #isShown = false;
  /** The app sends on one request for a surface at a time. */
  #isReading = false;
  #isAsked = false;
  /** After a read that gave nothing. */
  #pause = TRY_AGAIN;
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
      if (this.#isUp) void this.look();
      else this.#set({ isOld: true, says: undefined });
      return;
    }
    const { event } = notice;
    // A tool, such as an approved Proposal, is done when the model goes on.
    if (event.method !== "run.progress" || event.params.step.kind === "model") void this.look();
  }

  close(): void {
    this.#isUp = false;
    clearTimeout(this.#timer);
  }

  /** The user looks at the screen. Gives back what to do when they leave. */
  show(): () => void {
    this.#isShown = true;
    const look = () => void this.look();
    window.addEventListener("focus", look);
    document.addEventListener("visibilitychange", look);
    look();
    return () => {
      this.#isShown = false;
      clearTimeout(this.#timer);
      window.removeEventListener("focus", look);
      document.removeEventListener("visibilitychange", look);
    };
  }

  /** Nothing is read while another place is open: `show` reads it. */
  async look(): Promise<void> {
    this.#isAsked = true;
    if (this.#isReading) return;
    this.#isReading = true;
    // Another day is not today, however soon the answer comes.
    if (this.#isOver()) this.#set({ isOld: true });
    // Again when something has happened since, because that answer may be from before.
    while (this.#isAsked && this.#isUp && this.#isShown) {
      this.#isAsked = false;
      await this.#read();
    }
    this.#isReading = false;
    this.#wait();
  }

  async #read(): Promise<void> {
    const at = Date.now();
    try {
      const result = await this.#bridge.request("surface.read", { id: TODAY });
      if (result.status === "surface") {
        this.#set({
          seen: { answer: result, at },
          isOld: !this.#isUp || !isSameDay(at, Date.now()),
          says: undefined,
        });
      } else {
        this.#pause = REFUSED;
        const code = result.status === "refused" ? result.code : undefined;
        const says = code === "too_large" ? TOO_LARGE : code === "not_found" ? NOT_FOUND : FAILED;
        this.#set({ isOld: true, says });
      }
    } catch (code) {
      this.#pause = TRY_AGAIN;
      // Without a connection, the notice about the node says why. `busy`: a page before this one still reads.
      this.#set({ isOld: true, says: this.#isUp && code !== "busy" ? FAILED : undefined });
    }
  }

  /** Until the next try, or until the day is over. */
  #wait(): void {
    clearTimeout(this.#timer);
    // A window that comes back into view looks by itself.
    if (!this.#isUp || !this.#isShown || document.hidden) return;
    const now = Date.now();
    const next = this.#state.isOld ? this.#pause : Math.min(untilMidnight(now), CLOCK_CHECK);
    this.#timer = setTimeout(() => {
      if (this.#state.isOld || this.#isOver()) void this.look();
      else this.#wait();
    }, next);
  }

  #isOver(): boolean {
    const { seen } = this.#state;
    return seen !== undefined && !isSameDay(seen.at, Date.now());
  }

  #set(change: Partial<DayState>): void {
    this.#state = { ...this.#state, ...change };
    for (const listener of this.#listeners) listener();
  }
}
