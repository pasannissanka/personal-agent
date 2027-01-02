import type { Window as HappyWindow } from "happy-dom";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../app";
import type { Result } from "../bridge";
import { falseNode } from "./false-node";

vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);

let cleanUp = () => {};
beforeEach(() => {
  vi.useFakeTimers({ now: Date.parse("2026-03-02T09:00:00Z") });
  (window as unknown as HappyWindow).happyDOM.setViewport({ width: 960, height: 640 });
});
afterEach(() => {
  cleanUp();
  document.body.innerHTML = "";
  vi.useRealTimers();
});

const pass = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms));

async function open({ node, bridge } = falseNode()) {
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  act(() => root.render(<App bridge={bridge} />));
  cleanUp = () => act(() => root.unmount());
  const all = (selector: string) => [...box.querySelectorAll<HTMLElement>(selector)];
  const button = (label: string) => all("button").find((one) => one.textContent === label);
  const press = async (label: string) => {
    const found = button(label);
    if (!found) throw new Error(`no button ${label}`);
    act(() => found.click());
    await pass();
  };
  const field = (label = "Your question") => {
    const [found] = all(`textarea[aria-label="${label}"]`);
    if (!found) throw new Error(`no field ${label}`);
    return found as HTMLTextAreaElement;
  };
  const type = (text: string, label?: string) =>
    act(() => {
      const element = field(label);
      const { set } = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value") ?? {};
      set?.call(element, text);
      element.dispatchEvent(new Event("input", { bubbles: true }));
    });
  const key = async (init: KeyboardEventInit, label?: string) => {
    act(() => {
      field(label).dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, ...init }),
      );
    });
    await pass();
  };
  const main = () => all("main")[0]?.textContent ?? "";
  const isOff = (label: string) => button(label)?.getAttribute("aria-disabled") === "true";
  await press("Ask");
  return { box, node, all, button, press, field, type, key, main, isOff };
}
type Screen = Awaited<ReturnType<typeof open>>;

const askIt = async ({ type, press }: Screen, text = "A synthetic question") => {
  type(text);
  await press("Send");
};
const done = (text: string) =>
  ({
    outcome: "completed",
    answer: { text, data_class: "local_only", written_by: "model" },
  }) as const;

describe("a question", () => {
  it("shows who works on what and for how long, and then the answer", async () => {
    const screen = await open();
    const { node, main, field, button } = screen;
    expect(main()).toContain("This is a new conversation");
    await askIt(screen);
    expect(node.asked("ask")).toEqual([
      { method: "ask", params: { text: "A synthetic question", typed: true } },
    ]);
    expect(field().value).toBe("");
    expect(main()).toContain("A synthetic question");
    expect(main()).toContain("Your agents work on it0 s");
    expect(main()).toContain("You can send the next question when this one is done.");
    const run = node.run()?.run_id ?? "";
    act(() => node.step(run, { kind: "model" }));
    await pass(3000);
    expect(main()).toContain("Main agent is thinking3 s");
    act(() => node.step(run, { kind: "tool", tool: "query" }, "day-planner"));
    expect(main()).toContain("Day planner looks in your records");
    act(() => node.step(run, { kind: "tool", tool: "mcp__mail__list" }));
    expect(main()).toContain("Main agent uses list of mail");
    expect(main()).not.toContain("can take minutes");
    await pass(70_000);
    expect(main()).toContain("1 min 13 s");
    expect(main()).toContain("A model on this computer can take minutes");
    act(() => node.end(done("All is planned.")));
    await pass();
    expect(main()).toContain("AnswerAll is planned.");
    expect(main()).not.toContain("1 min");
    expect(button("Stop")).toBeUndefined();
  });

  it("says that an agent starts, and keeps the field closed meanwhile", async () => {
    const screen = await open();
    const { node, main, field, key, isOff } = screen;
    let resolve = (_: Result) => {};
    node.next.ask = [
      new Promise((done) => {
        resolve = done;
      }),
    ];
    await askIt(screen);
    await pass(2000);
    expect(main()).toContain("An agent starts2 s");
    expect(field().readOnly).toBe(true);
    expect(isOff("Send")).toBe(true);
    await key({});
    expect(node.asked("ask")).toHaveLength(1);
    resolve({ status: "refused", code: "busy" });
    await pass();
    expect(field().readOnly).toBe(false);
  });

  it("can be stopped", async () => {
    const screen = await open();
    const { node, press, main, isOff } = screen;
    await askIt(screen);
    const run_id = node.run()?.run_id;
    await press("Stop");
    expect(node.asked("run.cancel")).toEqual([{ method: "run.cancel", params: { run_id } }]);
    expect(isOff("Stopping…")).toBe(true);
    act(() => node.end({ outcome: "cancelled" }));
    await pass();
    expect(main()).toContain("This was stopped.");
  });

  it("goes on with the conversation, until a button starts a new one", async () => {
    const screen = await open();
    const { node, press, main, isOff } = screen;
    expect(isOff("New conversation")).toBe(true);
    await askIt(screen, "First");
    expect(isOff("New conversation")).toBe(true);
    act(() => node.end(done("One")));
    await pass();
    await askIt(screen, "Second");
    act(() => node.end(done("Two")));
    await pass();
    const [first] = node.conversations;
    expect(node.asked("ask")[1]?.params.conversation_id).toBe(first?.id);
    expect(main()).toMatch(/First.*One.*Second.*Two/);
    await press("New conversation");
    expect(main()).not.toContain("First");
    await askIt(screen, "Third");
    expect(node.asked("ask")[2]?.params).toEqual({ text: "Third", typed: true });
    expect(node.conversations).toHaveLength(2);
  });

  it("C-19 only typing fills the field, and only Enter or Send sends it, as typed text", async () => {
    const { node, type, key, press, field } = await open();
    type("Words of the user");
    await key({ shiftKey: true });
    await key({ isComposing: true });
    await key({ repeat: true });
    await key({ key: "a" });
    expect(node.asked("ask")).toEqual([]);
    for (const name of ["dragover", "drop"]) {
      const event = new Event(name, { bubbles: true, cancelable: true });
      field().dispatchEvent(event);
      expect(event.defaultPrevented, name).toBe(true);
    }
    expect(field().getAttribute("autocomplete")).toBe("off");
    await key({});
    expect(node.asked("ask")[0]?.params).toEqual({ text: "Words of the user", typed: true });
    act(() => node.end(done("Fine")));
    await pass();
    type("  \n ");
    await press("Send");
    expect(node.asked("ask")).toHaveLength(1);
  });

  it("C-15 C-29 shows HTML, links and Markdown of a model as text", async () => {
    const screen = await open();
    const { node, box, all, main } = screen;
    await askIt(screen, "<b>mine</b>");
    const text = "<img src=x onerror=alert(1)> [a](https://example.com) **b** \u202egnp.exe";
    act(() => node.end(done(text)));
    await pass();
    expect(main()).toContain(text.replace("\u202e", ""));
    expect(main()).toContain("<b>mine</b>");
    expect(all("img, a, b, strong")).toEqual([]);
    expect(box.innerHTML).not.toContain("\u202e");
  });
});

describe("what waits for the user", () => {
  it("C-13 a question of an agent is answered by a choice, and says that this approves nothing", async () => {
    const screen = await open();
    const { node, main, press, button } = screen;
    await askIt(screen);
    act(() => void node.asks("Which day?", { choices: ["Monday", "Friday"], untrusted: true }));
    await pass();
    expect(main()).toContain("Day planner asks youWhich day?");
    expect(main()).toContain("Your answer approves nothing. Never give a password or a code.");
    expect(main()).toContain("has read text that you did not write");
    expect(main()).not.toContain("Your agents work on it");
    const question_id = node.questions[0]?.id;
    await press("Friday");
    expect(node.asked("question.answer")[0]?.params).toEqual({
      question_id,
      answer: { kind: "choice", index: 1 },
    });
    expect(button("Friday")).toBeUndefined();
    expect(main()).toContain("Your agents work on it");
  });

  it("a question of an agent is answered by text", async () => {
    const screen = await open();
    const { node, main, type, key } = screen;
    await askIt(screen);
    act(() => void node.asks("Which name?"));
    await pass();
    type("Kestrel", "Your answer");
    await key({}, "Your answer");
    expect(node.asked("question.answer")[0]?.params.answer).toEqual({
      kind: "text",
      text: "Kestrel",
      typed: true,
    });
    expect(node.asked("ask")).toHaveLength(1);
    expect(main()).not.toContain("Which name?");
  });

  it("keeps an answer that no agent took, and offers it again", async () => {
    const screen = await open();
    const { node, main, press } = screen;
    await askIt(screen);
    act(() => void node.asks("Which day?", { choices: ["Monday"] }));
    await pass();
    const [asked] = node.questions;
    node.next["question.answer"] = [{ status: "refused", code: "agents_unavailable" }];
    node.questions = [];
    await press("Monday");
    expect(main()).toContain("Your node has your answer, but no agent could start");
    if (asked) node.questions = [asked];
    await press("Try again");
    const given = node.asked("question.answer");
    expect(given).toHaveLength(2);
    expect(given[1]).toEqual(given[0]);
    expect(main()).not.toContain("no agent could start");
  });

  it("says when somebody else has answered", async () => {
    const screen = await open();
    const { node, main, press } = screen;
    await askIt(screen);
    act(() => void node.asks("Which day?", { choices: ["Monday"] }));
    await pass();
    node.questions = [];
    await press("Monday");
    expect(main()).toContain("That question is answered already");
  });

  it("an approval leads to its place, and cannot be given here (C-13)", async () => {
    const screen = await open();
    const { node, main, press, all, isOff } = screen;
    await askIt(screen);
    act(() => node.waitsForApproval());
    await pass();
    expect(main()).toContain("An agent waits for your approval");
    // Nothing works, so there is nothing to stop.
    node.next["run.cancel"] = [{ status: "refused", code: "not_found" }];
    await press("Stop");
    expect(main()).toContain("There is nothing to stop now");
    expect(isOff("New conversation")).toBe(false);
    await press("Open Approvals");
    expect(all("[aria-current=page]")[0]?.textContent).toBe("Approvals");
    expect(node.asked("approval.decide")).toEqual([]);
    // Decided in a terminal, which no event tells.
    node.approvals = [];
    node.end(done("Written."), false);
    await pass(5000);
    await press("Ask");
    expect(main()).toContain("Written.");
    expect(main()).not.toContain("nothing to stop");
  });

  it("a question of another conversation is there too, and its answer leads to it", async () => {
    const screen = await open();
    const { node, main, press } = screen;
    await askIt(screen, "The first plan");
    act(() => void node.asks("Which day?", { choices: ["Monday"] }));
    await pass();
    await press("New conversation");
    expect(main()).toContain("This is about another conversation.");
    expect(main()).not.toContain("The first plan");
    await press("Monday");
    expect(main()).toContain("The first plan");
  });
});

describe("a window that opens again", () => {
  it("asks hostd for nothing about Ask before the user opens it", async () => {
    const { bridge, node } = falseNode();
    const box = document.createElement("div");
    const root = createRoot(box);
    act(() => root.render(<App bridge={bridge} />));
    act(() => node.tell({ kind: "node", state: "running" }));
    await pass(10_000);
    const methods = new Set(node.calls.map(({ method }) => method));
    expect([...methods].sort()).toEqual(["approval.list", "surface.read"]);
    act(() => root.unmount());
  });

  it("finds the conversation with its answer", async () => {
    const past = falseNode();
    past.has("An older one");
    const id = past.has("First", "Second");
    const screen = await open(past);
    expect(screen.main()).toMatch(/First.*About First.*Second.*About Second/);
    expect(screen.main()).not.toContain("An older one");
    await askIt(screen, "Third");
    expect(past.node.asked("ask")[0]?.params.conversation_id).toBe(id);
  });

  it("finds the run that goes on, and its answer without an event", async () => {
    const past = falseNode();
    past.start("Still open");
    await vi.advanceTimersByTimeAsync(60_000);
    const { main, node, button } = await open(past);
    expect(main()).toContain("Your agents work on it1 min 0 s");
    expect(button("Stop")).toBeDefined();
    node.end(done("Now it is done."), false);
    await pass(5000);
    expect(main()).toContain("Now it is done.");
    // And then it leaves hostd alone.
    const { length } = node.calls;
    await pass(60_000);
    expect(node.calls).toHaveLength(length);
  });

  it("finds an agent that waits for an answer", async () => {
    const past = falseNode();
    past.start("Still open");
    past.asks("Which day?");
    expect((await open(past)).main()).toContain("Which day?");
  });

  it("shows earlier questions page by page", async () => {
    const past = falseNode();
    past.node.page = 2;
    past.has("q1", "q2", "q3", "q4", "q5");
    const { main, press, button } = await open(past);
    expect(main()).not.toContain("q3");
    await press("Show earlier questions");
    await press("Show earlier questions");
    expect(main()).toMatch(/q1.*q2.*q3.*q4.*q5/);
    expect(button("Show earlier questions")).toBeUndefined();
  });

  it("reads again after a lost connection, and keeps what the user has typed", async () => {
    const screen = await open();
    const { node, main, type, field, press } = screen;
    await askIt(screen);
    type("The next one");
    act(() => node.tell({ kind: "node", state: "not_running" }));
    node.end({ outcome: "failed", code: "run.stopped" }, false);
    act(() => node.tell({ kind: "node", state: "running" }));
    await pass();
    expect(main()).toContain("The run was cut off");
    await press("Today");
    await press("Ask");
    expect(field().value).toBe("The next one");
  });

  it("starts empty when the conversation was deleted meanwhile", async () => {
    const past = falseNode();
    past.has("Gone soon");
    const screen = await open(past);
    past.conversations.length = 0;
    await askIt(screen, "Next");
    expect(screen.main()).toContain("This conversation is gone");
    expect(screen.main()).not.toContain("Gone soon");
    await screen.press("Send");
    expect(past.node.run()?.question.text).toBe("Next");
  });
});

describe("what can go wrong", () => {
  it.each([
    ["no_routing", undefined, "No model is set up", "Set up models and budgets"],
    ["busy", undefined, "Your node works on another question", "when that one is done"],
    ["stopping", undefined, "Your node is stopping", "when it runs"],
    ["no_agent", undefined, "The main agent is missing", "Install"],
    ["not_found", undefined, "This conversation is gone", "a new one"],
    ["agents_unavailable", "jail.bwrap_missing", "No agent can start", "package bubblewrap"],
    ["agents_unavailable", "launcher.refused", "No agent can start", "launcher.refused"],
  ] as const)(
    "a question refused as %s (%s) stays in the field",
    async (code, detail, title, next) => {
      const screen = await open();
      const { node, main, field } = screen;
      node.next.ask = [{ status: "refused", code, ...(detail && { detail }) }];
      await askIt(screen, "Keep me");
      expect(main()).toContain(title);
      expect(main()).toContain(next);
      expect(field().value).toBe("Keep me");
      // The next try works, and the notice goes.
      await screen.press("Send");
      expect(main()).not.toContain(title);
      expect(node.run()?.question.text).toBe("Keep me");
    },
  );

  it("a question that was not sent stays in the field", async () => {
    const screen = await open();
    screen.node.next.ask = ["not_running"];
    await askIt(screen, "Keep me");
    expect(screen.main()).toContain("Your question was not sent");
    expect(screen.field().value).toBe("Keep me");
  });

  it("a question sent while the last conversation is still read goes on with it", async () => {
    const past = falseNode();
    const last = past.has("The last one");
    let resolve = (_: Result) => {};
    const list = new Promise<Result>((done) => {
      resolve = done;
    });
    past.node.next["conversation.list"] = [list];
    const screen = await open(past);
    await askIt(screen, "So quick");
    await screen.key({});
    expect(past.node.asked("ask")).toEqual([]);
    expect(screen.main()).not.toContain("was not sent");
    const at = new Date().toISOString();
    const first_question = { text: "The last one", typed: true };
    const item = { id: last, started_at: at, last_at: at, first_question };
    await act(async () => resolve({ status: "conversations", items: [item], more: false }));
    await pass();
    const params = { text: "So quick", typed: true, conversation_id: last };
    expect(past.node.asked("ask")).toEqual([{ method: "ask", params }]);
    expect(screen.main()).toContain("The last one");
    expect(screen.field().value).toBe("");
  });

  it("starts no new conversation while the last one could not be read", async () => {
    const past = falseNode();
    past.has("The last one");
    past.node.next["conversation.list"] = ["not_running"];
    const screen = await open(past);
    await askIt(screen, "Keep me");
    expect(past.node.asked("ask")).toEqual([]);
    act(() => past.node.tell({ kind: "node", state: "running" }));
    await pass();
    expect(screen.main()).toContain("The last one");
    expect(screen.field().value).toBe("Keep me");
  });

  it("a question without a confirmation shows up when it has arrived", async () => {
    const past = falseNode();
    const screen = await open(past);
    const { node, main, field } = screen;
    node.next.ask = ["no_answer"];
    await askIt(screen, "Did it arrive?");
    expect(main()).toContain("Your question may have arrived");
    expect(field().value).toBe("Did it arrive?");
    node.start("Did it arrive?");
    await pass(5000);
    expect(main()).not.toContain("may have arrived");
    expect(field().value).toBe("");
    expect(main()).toContain("Your agents work on it");
  });

  it("does not take an older conversation for a question without a confirmation", async () => {
    const past = falseNode();
    past.has("An older one");
    const screen = await open(past);
    await screen.press("New conversation");
    await pass(1000);
    past.node.next.ask = ["no_answer"];
    await askIt(screen, "Did it arrive?");
    await pass(400_000);
    expect(screen.main()).not.toContain("An older one");
    const { length } = past.node.calls;
    await pass(60_000);
    expect(past.node.calls).toHaveLength(length);
  });

  it("a text that is too long is not sent", async () => {
    const screen = await open();
    await askIt(screen, "a".repeat(65_537));
    expect(screen.main()).toContain("Your text is too long");
    expect(screen.node.asked("ask")).toEqual([]);
  });

  it.each([
    ["LLM_QUEUED", "The model did not answer"],
    ["LLM_REFUSED", "The model refused the question"],
    ["MAX_TURNS", "The agent took too many steps"],
    ["run.stopped", "The run was cut off"],
    ["SOMETHING_NEW", "The run failed"],
  ])("a run that failed with %s says so, with a next step", async (code, title) => {
    const screen = await open();
    await askIt(screen);
    act(() => screen.node.end({ outcome: "failed", code }));
    await pass();
    expect(screen.main()).toContain(title);
    expect(screen.main()).toContain(`sk again`);
    expect(screen.main()).toContain(code);
  });

  it.each([
    [5, 5, 20, "The budget for these 8 hours is spent", "starts again on"],
    [5, 1, 20, "The model refused the question", "Set up models and budgets"],
    [5, 1, 1, "The budget for this week is spent", "starts again on"],
    [null, 0, 20, "Paid models are off", "Set up models and budgets"],
  ])(
    "with a budget of %s, of which %s is spent, and %s for the week: %s",
    async (limit, spent, week, title, next) => {
      const screen = await open();
      screen.node.budget = {
        window: { limit_usd: limit, spent_usd: spent, resets_at: "2026-03-02T17:00:00Z" },
        week: { limit_usd: week, spent_usd: 1, resets_at: "2026-03-09T00:00:00Z" },
      };
      await askIt(screen);
      act(() => screen.node.end({ outcome: "failed", code: "LLM_REFUSED" }));
      await pass();
      expect(screen.main()).toContain(title);
      expect(screen.main()).toContain(next);
    },
  );
});
