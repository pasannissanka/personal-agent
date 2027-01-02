import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../app";
import { falseNode } from "./false-node";

vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);

let cleanUp = () => {};
beforeEach(() => {
  vi.useFakeTimers({ now: Date.parse("2026-03-02T09:00:00Z") });
});
afterEach(() => {
  cleanUp();
  document.body.innerHTML = "";
  vi.useRealTimers();
});
const pass = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms));

/** The app with Ask open. Each press comes late enough to be meant for what stands there. */
async function open(node: ReturnType<typeof falseNode>) {
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  act(() => root.render(<App bridge={node.bridge} />));
  cleanUp = () => act(() => root.unmount());
  const all = (selector: string) => [...box.querySelectorAll<HTMLElement>(selector)];
  const main = () => all("main")[0]?.textContent ?? "";
  /** In the card with this text, when there is one. */
  const button = (label: string, text?: string) => {
    const buttons = all("button").filter((one) => one.textContent === label);
    if (text === undefined) return buttons[0];
    // The smallest part of the page with both.
    const around = (one: HTMLElement) => {
      let part: HTMLElement | null = one;
      while (part && !part.textContent?.includes("Last question")) part = part.parentElement;
      return part?.textContent ?? "";
    };
    return buttons.find((one) => around(one).includes(text));
  };
  const press = async (label: string, text?: string, wait = 600) => {
    await pass(wait);
    const found = button(label, text);
    if (!found) throw new Error(`no button ${label}`);
    act(() => found.click());
    await pass();
  };
  const isOff = (label: string, text?: string) =>
    button(label, text)?.getAttribute("aria-disabled") === "true";
  const type = (label: string, text: string) =>
    act(() => {
      const [element] = all(`[aria-label="${label}"]`);
      const proto = Object.getPrototypeOf(element);
      Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(element, text);
      element?.dispatchEvent(new Event("input", { bubbles: true }));
    });
  act(() => node.tell({ kind: "node", state: "running" }));
  await press("Ask");
  return { all, main, button, press, isOff, type };
}

describe("the list of conversations", () => {
  it("finds an earlier one by the words of its first question, and goes on with it", async () => {
    const node = falseNode();
    node.page = 2;
    const trip = node.has("Plan the synthetic TRIP", "And the way back?");
    for (const text of ["Water the plants", "Book a table", "What is a monad?"]) node.has(text);
    const { main, press, type } = await open(node);
    await press("Conversations");
    expect(main()).toMatch(/What is a monad\?.*Book a table.*Water the plants.*Plan the synthetic/);
    expect(main()).toContain("This one is open in Ask.");
    type("Find a conversation", "trip  plan");
    expect(main()).not.toContain("Water the plants");
    await press("Open", "Plan the synthetic TRIP");
    expect(main()).toMatch(/Plan the synthetic TRIP.*About Plan.*And the way back\?/);
    expect(main()).not.toContain("monad");
    type("Your question", "And then?");
    await press("Send");
    expect(node.asked("ask")[0]?.params).toEqual({
      text: "And then?",
      typed: true,
      conversation_id: trip,
    });
  });

  it("says when there is none, and when no first question has the words", async () => {
    const node = falseNode();
    const { main, press, type } = await open(node);
    await press("Conversations");
    expect(main()).toContain("There are no conversations.");
    await press("Back to Ask");
    node.has("Water the plants");
    await press("Conversations");
    type("Find a conversation", "trip");
    expect(main()).toContain("No first question has these words.");
  });

  it("hides no run that works, but opens another conversation while one waits for the user", async () => {
    const node = falseNode();
    node.has("An earlier one");
    node.start("Still open");
    const { main, press, isOff } = await open(node);
    await press("Conversations");
    expect(isOff("Open", "An earlier one")).toBe(true);
    expect(isOff("Open", "Still open")).toBe(false);
    expect(main()).toContain("You can open another conversation when it is done.");
    act(() => void node.asks("Which day?"));
    await pass();
    await press("Open", "An earlier one");
    expect(main()).toContain("About An earlier one");
    expect(main()).toContain("This is about another conversation.");
  });

  it("reads the list again after a failure", async () => {
    const node = falseNode();
    node.has("Water the plants");
    const { main, press } = await open(node);
    node.next["conversation.list"] = [{ status: "refused", code: "not_found" }];
    await press("Conversations");
    expect(main()).toContain("The list could not be read.");
    await pass(5000);
    expect(main()).toContain("Water the plants");
    expect(main()).not.toContain("could not be read");
  });

  it("shows a question of a file without what could hide its text", async () => {
    const node = falseNode();
    node.has("safe \u202etxet\u0007");
    const { main, press } = await open(node);
    await press("Conversations");
    expect(main()).toContain("safe txet");
  });
});

describe("deleting a conversation", () => {
  const MEANS =
    "It is never shown or sent to a model again. If it waits for you, its run ends. Its text stays in the event log of this node, and saved notes stay.";

  it("asks first, says what it does, and deletes only after the yes", async () => {
    const node = falseNode();
    const old = node.has("An earlier one");
    node.has("The last one");
    const { main, press, button } = await open(node);
    await press("Conversations");
    expect(main()).not.toContain(MEANS);
    await press("Delete", "An earlier one");
    expect(main()).toContain(`Delete this conversation?${MEANS}`);
    await press("Keep it");
    expect(main()).not.toContain(MEANS);
    await press("Delete", "An earlier one");
    expect(node.asked("conversation.delete")).toEqual([]);
    await press("Delete it");
    const params = { conversation_id: old };
    expect(node.asked("conversation.delete")).toEqual([{ method: "conversation.delete", params }]);
    expect(main()).toContain("The conversation is deleted");
    expect(button("Open", "An earlier one")).toBeUndefined();
    expect(button("Open", "The last one")).toBeDefined();
    // It is not there any more when the user comes back.
    await press("Back to Ask");
    expect(main()).toContain("The last one");
    await press("Conversations");
    expect(main()).not.toContain("An earlier one");
  });

  it("takes no press right after something moved", async () => {
    const node = falseNode();
    node.has("The last one");
    const { main, press } = await open(node);
    await press("Conversations");
    await press("Delete", "The last one", 0);
    expect(main()).not.toContain(MEANS);
    await press("Delete", "The last one");
    await press("Delete it", undefined, 0);
    expect(node.asked("conversation.delete")).toEqual([]);
    await press("Delete it");
    expect(node.asked("conversation.delete")).toHaveLength(1);
  });

  it("leaves nothing of the open one in Ask, and the next question starts a new one", async () => {
    const node = falseNode();
    node.has("An earlier one");
    node.start("Secret plans");
    node.asks("Which day?");
    const { main, press, type } = await open(node);
    expect(main()).toContain("Which day?");
    await press("Conversations");
    await press("Delete", "Secret plans");
    await press("Delete it");
    await press("Back to Ask");
    for (const gone of ["Secret plans", "Which day?", "An earlier one"]) {
      expect(main()).not.toContain(gone);
    }
    type("Your question", "Something else");
    await press("Send");
    expect(node.asked("ask")[0]?.params).toEqual({ text: "Something else", typed: true });
  });

  it("keeps one in which an agent works", async () => {
    const node = falseNode();
    node.start("Still open");
    const { main, press } = await open(node);
    await press("Conversations");
    await press("Delete", "Still open");
    await press("Delete it");
    expect(main()).toContain("An agent works in this conversationNothing was deleted.");
    await press("Back to Ask");
    expect(main()).toContain("Still open");
  });

  it.each([
    ["not_running", "Nothing was deleted"],
    ["no_answer", "The conversation may be deleted."],
  ])("says what is known after %s", async (code, says) => {
    const node = falseNode();
    node.has("The last one");
    const { main, press, button } = await open(node);
    await press("Conversations");
    await press("Delete", "The last one");
    node.next["conversation.delete"] = [code];
    await press("Delete it");
    expect(main()).toContain(says);
    expect(button("Delete", "The last one")).toBeDefined();
  });

  it("takes none for deleted that only moved while the pages of the list were read", async () => {
    const node = falseNode();
    const moved = node.has("An earlier one");
    node.has("The last one");
    const { main, press, all } = await open(node);
    await press("Conversations");
    await press("Back to Ask");
    const first_question = { text: "The last one", typed: true };
    const at = new Date().toISOString();
    const last = { id: String(node.conversations[1]?.id), started_at: at, last_at: at };
    const item = { ...last, first_question };
    // One is on two pages, and the other on none.
    const items = [item, item];
    node.next["conversation.list"] = [{ status: "conversations", items, more: false }];
    await press("Conversations");
    expect(node.asked("conversation.read").at(-1)?.params).toEqual({ conversation_id: moved });
    expect(main()).toContain("An earlier one");
    expect(main()).not.toContain("is gone");
    expect(all("button").filter((one) => one.textContent === "Delete")).toHaveLength(2);
  });

  it("learns from the list that it was deleted after all, also in Ask", async () => {
    const node = falseNode();
    node.has("The last one");
    const { main, press, button } = await open(node);
    await press("Conversations");
    await press("Delete", "The last one");
    node.next["conversation.delete"] = ["no_answer"];
    node.conversations.length = 0;
    await press("Delete it");
    expect(main()).toContain("This conversation is gone");
    expect(button("Open")).toBeUndefined();
    await press("Back to Ask");
    expect(main()).toContain("This is a new conversation.");
  });
});

describe("C-04 something that the model may not see", () => {
  const LEFT_OUT = "A part of this conversation was left out here";

  it("is said under the question, and only there", async () => {
    const node = falseNode();
    const id = node.has("The last one");
    const { main, press, type, all } = await open(node);
    type("Your question", "And then?");
    const { run } = node.start("And then?", id);
    node.next.ask = [
      { status: "started", run_id: run, conversation_id: id, earlier_withheld: true },
    ];
    await press("Send");
    expect(main()).toMatch(/The last one.*And then\?A part of this conversation was left out here/);
    act(() => node.end({ outcome: "cancelled" }));
    await press("Today");
    await press("Ask");
    expect(all("main")[0]?.textContent?.split(LEFT_OUT)).toHaveLength(2);
    expect(JSON.stringify(node.asked("ask"))).not.toContain("left out");
  });

  it("is also said when a run goes on after an answer or an approval", async () => {
    const node = falseNode();
    const { id, run } = node.start("Plan my day");
    node.asks("Which day?", { choices: ["Monday"] });
    const { main, press } = await open(node);
    const started = { status: "started", run_id: run, conversation_id: id } as const;
    node.next["question.answer"] = [{ ...started, earlier_withheld: false }];
    await press("Monday");
    expect(main()).not.toContain(LEFT_OUT);
    node.questions = [];
    act(() => void node.waitsForApproval());
    await pass();
    await press("Open Approvals");
    node.next["approval.decide"] = [{ ...started, earlier_withheld: true }];
    await press("No");
    await press("Ask");
    expect(main()).toContain(LEFT_OUT);
  });
});
