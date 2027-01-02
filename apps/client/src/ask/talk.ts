/**
 * The conversation that Ask shows. hostd has it, and this only reads it: what a run is told by an event is read again
 * from hostd, so a closed window, a lost connection or an answer from a terminal leaves nothing out.
 */
import type { Bridge, Notice, Result } from "../bridge";
import { all } from "../lists";
import { SAID, type Say, type Step, whyBudget, whyNotSent, whyRefused } from "./words";

type ItemOf<S extends Result["status"]> = Extract<
  Result,
  { status: S; items: unknown }
>["items"][number];
export type Turn = ItemOf<"conversation">;
export type Question = ItemOf<"questions">;
export type Started = Extract<Result, { status: "started" }>;
export type UserAnswer = { kind: "text"; text: string } | { kind: "choice"; index: number };

export interface TalkState {
  /** Whether the last conversation has been read once. */
  isRead: boolean;
  conversation: string | undefined;
  /** The oldest first. */
  turns: readonly Turn[];
  hasEarlier: boolean;
  /** The question that hostd has not taken yet. */
  sending: { text: string; at: number } | undefined;
  /** What the run did last, when an event has said it. */
  step: { runId: string; agent: string; step: Step } | undefined;
  /** All that wait for the user, also of other conversations. */
  questions: readonly Question[];
  /** How many approvals the open run waits for. */
  approvals: number;
  isStopping: boolean;
  /** The question whose answer is on its way. */
  answering: string | undefined;
  /** An answer that hostd has and no agent took. The same one again offers it again. */
  kept: { question: Question; answer: UserAnswer } | undefined;
  trouble: Say | undefined;
  /** Why a run failed, where more than its code is known. */
  why: Readonly<Record<string, Say>>;
  /** The runs whose model may not see something said earlier (C-04). Only the answer that starts a run says so. */
  withheld: Readonly<Record<string, true>>;
  /** What the user has typed: the question under `""`, and answers under the id of their question. */
  drafts: Readonly<Record<string, string>>;
}

const NOTHING: TalkState = {
  isRead: false,
  conversation: undefined,
  turns: [],
  hasEarlier: false,
  sending: undefined,
  step: undefined,
  questions: [],
  approvals: 0,
  isStopping: false,
  answering: undefined,
  kept: undefined,
  trouble: undefined,
  why: {},
  withheld: {},
  drafts: {},
};
/** What another conversation starts with. */
const FRESH = {
  conversation: undefined,
  turns: [],
  hasEarlier: false,
  step: undefined,
  approvals: 0,
  isStopping: false,
  trouble: undefined,
} satisfies Partial<TalkState>;

/** What the contract has room for. */
const MAX_TEXT = 65_536;
/** Events come only for what this page asked. Something that a terminal did is seen at the next look. */
const LOOK_AGAIN = 5_000;
/** How long a question that hostd did not confirm may take to show up. */
const LOOK_FOR = 300_000;
/** Then hostd may have done what it was asked. */
const isUnsure = (code: unknown) => code === "no_answer" || code === "bad_answer";

/** The run that has not ended, if there is one. */
export const openTurn = ({ turns }: TalkState) => {
  const last = turns.at(-1);
  return last?.end === null ? last : undefined;
};

/** Whether the open run waits for the user, so that no agent works on it. */
export function isWaiting(state: TalkState): boolean {
  const run = openTurn(state)?.run_id;
  return (
    run !== undefined && (state.approvals > 0 || state.questions.some((q) => q.run_id === run))
  );
}

/** Another conversation would hide a run that works, and hostd takes no other question meanwhile. */
export const canLeave = (state: TalkState) =>
  !state.sending && (!openTurn(state) || isWaiting(state));
export const canStartNew = (state: TalkState) => state.turns.length > 0 && canLeave(state);

export class Talk {
  #state = NOTHING;
  readonly #bridge: Bridge;
  readonly #listeners = new Set<() => void>();
  #isOpen = false;
  /** Counts the changes after which an answer to an earlier look says nothing any more. */
  #turn = 0;
  #looking: Promise<void> | undefined;
  #lookAgain = false;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #unsure: { text: string; at: number } | undefined;

  constructor(bridge: Bridge) {
    this.#bridge = bridge;
  }

  readonly snapshot = () => this.#state;
  readonly subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => void this.#listeners.delete(listener);
  };

  /** Reads the last conversation, the first time that the user looks at it. */
  open(): void {
    if (this.#isOpen) return;
    this.#isOpen = true;
    void this.look();
  }

  close(): void {
    this.#isOpen = false;
    clearTimeout(this.#timer);
  }

  hear(notice: Notice): void {
    if (!this.#isOpen) return;
    if (notice.kind === "node") {
      if (notice.state === "running") void this.look();
      return;
    }
    const { event } = notice;
    if (event.method === "run.progress") {
      const { run_id: runId, agent, step } = event.params;
      this.#set({ step: { runId, agent, step } });
    } else {
      void this.look();
    }
  }

  setDraft(key: string, text: string): void {
    if (key === "" && this.#state.sending) return;
    this.#set({ drafts: { ...this.#state.drafts, [key]: text } });
  }

  /** Sends what is in the field. Only the user's Enter or press of Send comes here (C-19). */
  async ask(): Promise<void> {
    const { drafts, sending } = this.#state;
    const text = drafts[""] ?? "";
    if (sending || openTurn(this.#state) || text.trim() === "") return;
    if (text.length > MAX_TEXT) {
      this.#set({ trouble: SAID.tooLong });
      return;
    }
    const at = Date.now();
    this.#unsure = undefined;
    this.#set({ sending: { text, at }, trouble: undefined });
    // Else it would start a new conversation, and then the last one would take its place.
    if (!this.#state.isRead) await this.#looking;
    const { conversation, isRead } = this.#state;
    // A run that still goes on in the last conversation is on the screen now.
    if (!isRead || openTurn(this.#state)) {
      this.#set({ sending: undefined, ...(!isRead && { trouble: whyNotSent("") }) });
      return;
    }
    const params = { text, typed: true, ...(conversation && { conversation_id: conversation }) };
    try {
      const result = await this.#bridge.request("ask", params);
      if (result.status === "started") {
        const { run_id, conversation_id } = result;
        const asked_at = new Date(at).toISOString();
        const turn: Turn = { run_id, asked_at, question: { text, typed: true }, end: null };
        this.#turn += 1;
        this.#note(result);
        this.#set({
          conversation: conversation_id,
          turns: [...this.#state.turns, turn],
          drafts: { ...this.#state.drafts, "": "" },
        });
      } else if (result.status === "refused") {
        if (result.code === "not_found") this.#leave();
        this.#set({ trouble: whyRefused(result) });
      }
    } catch (code) {
      if (isUnsure(code)) this.#unsure = { text, at };
      this.#set({ trouble: isUnsure(code) ? SAID.unsure : whyNotSent(String(code)) });
    }
    this.#set({ sending: undefined });
    await this.look();
  }

  /** Answers a question of an agent. It never approves anything (C-13). */
  async answer(question: Question, answer: UserAnswer): Promise<void> {
    if (this.#state.answering) return;
    if (answer.kind === "text") {
      if (answer.text.trim() === "") return;
      if (answer.text.length > MAX_TEXT) {
        this.#set({ trouble: SAID.tooLong });
        return;
      }
    }
    this.#set({ answering: question.id, trouble: undefined });
    try {
      const result = await this.#bridge.request("question.answer", {
        question_id: question.id,
        answer: answer.kind === "text" ? { ...answer, typed: true } : answer,
      });
      if (result.status === "started") {
        const { [question.id]: _, ...drafts } = this.#state.drafts;
        // It can be a question of another conversation, which is the one that goes on now.
        if (result.conversation_id !== this.#state.conversation) this.#leave();
        this.#turn += 1;
        this.#note(result);
        const questions = this.#state.questions.filter(({ id }) => id !== question.id);
        this.#set({ conversation: result.conversation_id, drafts, questions, kept: undefined });
      } else if (result.status === "refused") {
        const { code } = result;
        if (code === "agents_unavailable") this.#set({ kept: { question, answer } });
        else if (code === "not_pending" || code === "not_found") {
          this.#set({ kept: undefined, trouble: SAID.answered });
        } else this.#set({ trouble: code === "busy" ? whyRefused(result) : SAID.notAnswered });
      }
    } catch {
      // When hostd has it after all, the question is gone at the next look.
      this.#set({ trouble: SAID.notAnswered });
    }
    this.#set({ answering: undefined });
    await this.look();
  }

  async stop(): Promise<void> {
    const run = openTurn(this.#state);
    if (!run || this.#state.isStopping) return;
    this.#set({ isStopping: true, trouble: undefined });
    try {
      const { status } = await this.#bridge.request("run.cancel", { run_id: run.run_id });
      await this.look();
      if (status === "ack") return;
      this.#set({ isStopping: false });
      // It waits, or it was over already.
      if (openTurn(this.#state)?.run_id !== run.run_id) return;
      this.#set({ trouble: isWaiting(this.#state) ? SAID.waits : SAID.stuck });
    } catch {
      this.#set({ isStopping: false, trouble: SAID.notStopped });
    }
  }

  /** The next question starts a new conversation. The one before stays with hostd. */
  startNew(): void {
    if (!canStartNew(this.#state)) return;
    this.#unsure = undefined;
    this.#leave();
    void this.look();
  }

  /** The user has chosen an earlier conversation. */
  choose(conversation: string): void {
    if (conversation === this.#state.conversation || canLeave(this.#state))
      this.#goTo(conversation);
  }

  /** hostd shows this conversation no more. */
  forget(conversation: string): void {
    const { conversation: current, kept, turns } = this.#state;
    if (conversation === current) {
      this.#unsure = undefined;
      this.#leave();
      if (turns.some(({ run_id }) => run_id === kept?.question.run_id)) {
        this.#set({ kept: undefined });
      }
    }
    // Its questions are gone too.
    void this.look();
  }

  /** The user has decided about a call, and its conversation goes on. hostd works on one question at a time. */
  goOn(started: Started): void {
    this.#note(started);
    this.#goTo(started.conversation_id);
  }

  #goTo(conversation: string | undefined): void {
    if (conversation !== undefined && conversation !== this.#state.conversation) {
      this.#unsure = undefined;
      this.#leave();
      this.#set({ conversation });
    }
    if (this.#isOpen) void this.look();
  }

  async readEarlier(): Promise<void> {
    const { conversation, turns } = this.#state;
    const [first] = turns;
    if (!conversation || !first) return;
    const now = this.#turn;
    try {
      const page = await this.#bridge.request("conversation.read", {
        conversation_id: conversation,
        after: first.run_id,
      });
      if (now !== this.#turn || page.status !== "conversation") return;
      const known = new Set(this.#state.turns.map(({ run_id }) => run_id));
      const earlier = page.items.filter(({ run_id }) => !known.has(run_id)).reverse();
      this.#set({ turns: [...earlier, ...this.#state.turns], hasEarlier: page.more });
    } catch {
      this.#set({ trouble: SAID.notRead });
    }
  }

  /** Reads from hostd what is on the screen. One look at a time; a call meanwhile leads to one more. */
  look(): Promise<void> {
    this.#lookAgain = true;
    this.#looking ??= this.#lookUntilDone().finally(() => {
      this.#looking = undefined;
    });
    return this.#looking;
  }

  async #lookUntilDone(): Promise<void> {
    clearTimeout(this.#timer);
    let isRead = false;
    while (this.#lookAgain && this.#isOpen) {
      this.#lookAgain = false;
      try {
        await this.#read();
        isRead = true;
      } catch {
        // The notice about the node says why.
        isRead = false;
      }
    }
    if (this.#unsure && Date.now() - this.#unsure.at > LOOK_FOR) this.#unsure = undefined;
    if (this.#isOpen && (!isRead || openTurn(this.#state) || this.#unsure)) {
      this.#timer = setTimeout(() => void this.look(), LOOK_AGAIN);
    }
  }

  async #read(): Promise<void> {
    const now = this.#turn;
    const { isRead } = this.#state;
    let { conversation } = this.#state;
    if (!conversation && (!isRead || this.#unsure)) {
      const list = await this.#bridge.request("conversation.list", {});
      if (now !== this.#turn || list.status !== "conversations") return;
      // The one with the latest question comes first.
      const [last] = list.items;
      const isNew = !isRead || Date.parse(last?.last_at ?? "") >= (this.#unsure?.at ?? 0);
      conversation = isNew ? last?.id : undefined;
    }
    if (conversation) {
      const page = await this.#bridge.request("conversation.read", {
        conversation_id: conversation,
      });
      if (now !== this.#turn) return;
      if (page.status === "conversation") this.#show(conversation, page);
      // Deleted in the meantime.
      else if (page.status === "refused" && page.code === "not_found") this.#leave();
    }
    const questions = await all(async (from) => {
      const page = await this.#bridge.request("question.list", from);
      return page.status === "questions" ? page : undefined;
    });
    const run = openTurn(this.#state);
    const approvals = run
      ? await all(async (from) => {
          const page = await this.#bridge.request("approval.list", from);
          return page.status === "approvals" ? page : undefined;
        })
      : [];
    if (now !== this.#turn) return;
    const { kept, trouble, turns } = this.#state;
    const isOver = turns.some(({ run_id, end }) => end && run_id === kept?.question.run_id);
    const isPast = !run && (trouble === SAID.waits || trouble === SAID.stuck);
    this.#set({
      isRead: true,
      questions,
      approvals: approvals.filter(({ run_id }) => run_id === run?.run_id).length,
      isStopping: this.#state.isStopping && run !== undefined,
      ...(isOver && { kept: undefined }),
      ...(isPast && { trouble: undefined }),
    });
    await this.#explain();
  }

  #show(conversation: string, page: Extract<Result, { status: "conversation" }>): void {
    const ids = new Set(page.items.map(({ run_id }) => run_id));
    const earlier = this.#state.turns.filter(({ run_id }) => !ids.has(run_id));
    const turns = [...earlier, ...[...page.items].reverse()];
    const hasEarlier = earlier.length > 0 ? this.#state.hasEarlier : page.more;
    const { text, at } = this.#unsure ?? {};
    const last = turns.at(-1);
    // The question that hostd did not confirm has arrived.
    if (
      last &&
      at !== undefined &&
      last.question.text === text &&
      Date.parse(last.asked_at) >= at
    ) {
      this.#unsure = undefined;
      this.#set({ trouble: undefined, drafts: { ...this.#state.drafts, "": "" } });
    } else if (at !== undefined && !this.#state.conversation && this.#state.isRead) return;
    this.#set({ conversation, turns, hasEarlier });
  }

  /** hostd refuses a paid model without telling the agent why. Its budget says whether that was it. */
  async #explain(): Promise<void> {
    const last = this.#state.turns.at(-1);
    if (last?.end?.outcome !== "failed" || last.end.code !== "LLM_REFUSED") return;
    if (this.#state.why[last.run_id]) return;
    const host = await this.#bridge.request("status", {});
    const why = host.status === "host" ? whyBudget(host.budget) : undefined;
    if (why) this.#set({ why: { ...this.#state.why, [last.run_id]: why } });
  }

  #note({ run_id, earlier_withheld }: Started): void {
    if (!earlier_withheld) return;
    this.#set({ withheld: { ...this.#state.withheld, [run_id]: true } });
  }

  #leave(): void {
    this.#turn += 1;
    this.#set(FRESH);
  }

  #set(change: Partial<TalkState>): void {
    this.#state = { ...this.#state, ...change };
    for (const listener of this.#listeners) listener();
  }
}
