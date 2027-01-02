/** For tests: a node behind the bridge, which keeps conversations as hostd does (apps/host, src/cli/local.ts). */
import { vi } from "vitest";
import type { Bridge, Method, Notice, Result } from "../bridge";
import type { Question, Turn } from "./talk";
import type { Refusal, Step } from "./words";

type Approval = Extract<Result, { status: "approvals" }>["items"][number];
type Surface = Extract<Result, { status: "surface" }>;
type Host = Extract<Result, { status: "host" }>;
type Note = Extract<Result, { status: "memory" }>["items"][number];
type LocalObject = Extract<Result, { status: "objects" }>["items"][number];

export function falseNode() {
  let count = 0;
  const newId = () => `01JD${String(++count).padStart(22, "0")}`;
  let hear = (_: Notice) => {};
  /** The oldest first, and so are their turns. */
  const conversations: { id: string; turns: Turn[] }[] = [];
  const node = {
    conversations,
    questions: [] as Question[],
    approvals: [] as Approval[],
    /** The next answers of a method instead of its own: a result, or the code that the bridge throws. */
    next: {} as Partial<Record<Method, (Result | string | Promise<Result>)[]>>,
    /** Without one, hostd has none. */
    surface: undefined as Surface | undefined,
    budget: undefined as Host["budget"],
    /** Instead of parts of its own `status`. */
    host: {} as Partial<Host>,
    notes: [] as Note[],
    objects: [] as LocalObject[],
    /** How many turns, notes or objects one page has. */
    page: 50,
    calls: [] as { method: Method; params: Record<string, unknown> }[],
    asked: (method: Method) => node.calls.filter((call) => call.method === method),
    tell: (notice: Notice) => hear(notice),
    run: () => conversations.flatMap(({ turns }) => turns).findLast(({ end }) => end === null),
    /** A conversation with these questions, all answered. */
    has(...texts: string[]) {
      const id = newId();
      const turns = texts.map((text) => turnOf(text, { text: `About ${text}` }));
      conversations.push({ id, turns });
      return id;
    },
    start(text: string, id = newId()) {
      const known = conversations.find((one) => one.id === id);
      const turn: Turn = { ...turnOf(text), end: null };
      if (known) known.turns.push(turn);
      else conversations.push({ id, turns: [turn] });
      return { id, run: turn.run_id };
    },
    step(run_id: string, step: Step, agent = "coordinator") {
      hear({ kind: "run", event: { method: "run.progress", params: { run_id, agent, step } } });
    },
    /** Ends the open run. `isTold`: whether an event says so. */
    end(end: NonNullable<Turn["end"]>, isTold = true) {
      const run = node.run();
      if (!run) throw new Error("no run is open");
      run.end = end;
      const params = { run_id: run.run_id, end: { outcome: "cancelled" as const } };
      if (isTold) hear({ kind: "run", event: { method: "run.ended", params } });
    },
    asks(text: string, more: Partial<Question> = {}) {
      const run_id = node.run()?.run_id ?? newId();
      const id = newId();
      const question = { id, run_id, agent: "day-planner", text, choices: [], untrusted: false };
      node.questions.push({ ...question, ...more });
      hear({ kind: "run", event: { method: "run.asked", params: { run_id, questions: [id] } } });
      return id;
    },
    note(more: Partial<Note> = {}) {
      const id = newId();
      const text = "Synthetic: likes short answers.";
      const rest = { owner: "coordinator", state: "candidate", data_class: "local_only" } as const;
      node.notes.push({ id, text, ...rest, ...more });
      return id;
    },
    waitsForApproval(more: Partial<Approval> = {}) {
      const run_id = node.run()?.run_id ?? newId();
      const id = newId();
      const call = { agent: "coordinator", tool: "propose", args: {}, risk: "reversible" } as const;
      node.approvals.push({ id, run_id, ...call, ...more });
      hear({ kind: "run", event: { method: "run.paused", params: { run_id, approvals: [id] } } });
      return id;
    },
  };

  function turnOf(text: string, answer?: { text: string }): Turn {
    return {
      run_id: newId(),
      asked_at: new Date().toISOString(),
      question: { text, typed: true },
      end: {
        outcome: "completed",
        ...(answer && { answer: { ...answer, data_class: "local_only", written_by: "model" } }),
      },
    };
  }
  const refused = (code: Refusal["code"]): Result => ({ status: "refused", code });

  const started = (run_id: string): Result => {
    const of = conversations.find(({ turns }) => turns.some((turn) => turn.run_id === run_id));
    return { status: "started", run_id, conversation_id: of?.id ?? newId() };
  };

  /** One page of what comes in the order of its keys. */
  function pageOf<T>(list: readonly T[], keyOf: (item: T) => string, after: unknown) {
    const rest = after === undefined ? list : list.filter((item) => keyOf(item) > String(after));
    const items = structuredClone(rest.slice(0, node.page));
    return { items, more: items.length < rest.length };
  }

  function answer(method: Method, params: Record<string, unknown>): Result {
    switch (method) {
      case "ask": {
        const isGone =
          params.conversation_id !== undefined &&
          conversations.every(({ id }) => id !== params.conversation_id);
        if (isGone) return refused("not_found");
        const { id, run } = node.start(String(params.text), params.conversation_id as string);
        return { status: "started", run_id: run, conversation_id: id };
      }
      case "run.cancel":
        return node.run()?.run_id === params.run_id ? { status: "ack" } : refused("not_found");
      case "conversation.list": {
        const items = conversations.map(({ id, turns }) => ({
          id,
          started_at: turns[0]?.asked_at ?? "",
          last_at: turns.at(-1)?.asked_at ?? "",
          first_question: turns[0]?.question ?? { text: "", typed: true },
        }));
        const rest = items.reverse().slice(items.findIndex(({ id }) => id === params.after) + 1);
        const more = rest.length > node.page;
        return { status: "conversations", items: rest.slice(0, node.page), more };
      }
      case "conversation.read": {
        const found = conversations.find(({ id }) => id === params.conversation_id);
        if (!found) return refused("not_found");
        const all = [...found.turns].reverse();
        const from = all.findIndex(({ run_id }) => run_id === params.after) + 1;
        const items = structuredClone(all.slice(from, from + node.page));
        return { status: "conversation", items, more: from + items.length < all.length };
      }
      case "conversation.delete": {
        const at = conversations.findIndex(({ id }) => id === params.conversation_id);
        if (at < 0) return refused("not_found");
        const run = conversations[at]?.turns.find(({ end }) => end === null)?.run_id;
        const waits = [...node.questions, ...node.approvals].some(({ run_id }) => run_id === run);
        if (run && !waits) return refused("busy");
        node.questions = node.questions.filter(({ run_id }) => run_id !== run);
        node.approvals = node.approvals.filter(({ run_id }) => run_id !== run);
        conversations.splice(at, 1);
        return { status: "ack" };
      }
      case "question.list":
        return { status: "questions", items: [...node.questions], more: false };
      case "approval.list":
        return { status: "approvals", items: [...node.approvals], more: false };
      case "approval.decide": {
        const waits = node.approvals.find(({ id }) => id === params.approval_id);
        if (!waits) return refused("not_pending");
        node.approvals = node.approvals.filter((one) => one !== waits);
        return started(waits.run_id);
      }
      case "question.answer": {
        const asked = node.questions.find(({ id }) => id === params.question_id);
        if (!asked) return refused("not_pending");
        node.questions = node.questions.filter((question) => question !== asked);
        return started(asked.run_id);
      }
      case "surface.read":
        return node.surface ? structuredClone(node.surface) : refused("not_found");
      case "status":
        return {
          status: "host",
          host_version: "0.0.0",
          agents: { status: "ready" },
          routing: null,
          ...(node.budget && { budget: node.budget }),
          ...node.host,
        };
      case "memory.list":
        return { status: "memory", ...pageOf(node.notes, ({ id }) => id, params.after) };
      case "memory.promote":
      case "memory.discard": {
        const note = node.notes.find(({ id }) => id === params.id);
        if (!note) return refused("not_found");
        if (method === "memory.promote") note.state = "active";
        else node.notes = node.notes.filter((one) => one !== note);
        return { status: "ack" };
      }
      case "object.list": {
        const ofKind = node.objects.filter(({ kind }) => kind === params.kind);
        return { status: "objects", ...pageOf(ofKind, ({ ref }) => ref, params.after) };
      }
      default:
        throw new Error(`no answer for ${method}`);
    }
  }

  const bridge: Bridge = {
    async request(method, params) {
      node.calls.push({ method, params });
      const next = node.next[method]?.shift();
      if (typeof next === "string") throw next;
      return next ?? answer(method, params);
    },
    listen: vi.fn((listener) => {
      hear = listener;
    }),
    openSetup: vi.fn(async () => {}),
  };
  return Object.assign(node, { bridge, node });
}
