import type { Window as HappyWindow } from "happy-dom";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../app";
import { falseNode } from "../ask/false-node";
import type { Result } from "../bridge";
import { money, readRules } from "./words";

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

const ROUTING = {
  version: "1.0.0",
  status: "active",
  tiers: [
    { tier: "local", provider: "local", model: "local:example-text" },
    { tier: "small", provider: "example", model: "cloud:example-small" },
  ],
} as const;
const BUDGET = {
  window: { limit_usd: 2, spent_usd: 0.121, resets_at: "2026-03-02T14:30:00Z" },
  week: { limit_usd: 10, spent_usd: 10, resets_at: "2026-03-09T00:00:00Z" },
};
const PLANNER = {
  description: "Plans one day.",
  prompt: "A synthetic prompt.",
  promptClass: "shareable",
  mode: "proposer",
  model: "small",
  tools: ["query", "solve"],
  disallowedTools: ["run_subagent"],
  dataClearance: "pseudonymizable",
  riskCeiling: "reversible",
  maxTurns: 12,
  maxBudget: 0.05,
};
/** As the pack that ships with the app has it. */
const { promptClass: _, ...UNMARKED } = PLANNER;
const BUILT_IN = {
  ...UNMARKED,
  ...{ role: "coordinator", status: "draft", provenance: null, authoredBy: "vendor" },
  tools: ["memory", "ask_user"],
  engines: ["schedule.cpsat"],
};
const object = (n: number, more: object) => ({
  ref: `01JZ000000000000000000000${n}`,
  id: `object-${n}`,
  version: "1.0.0",
  author: "user" as const,
  body: {},
  ...more,
});

async function open(prepare = (_: ReturnType<typeof falseNode>["node"]) => {}) {
  const { node, bridge } = falseNode();
  node.host = { routing: { ...ROUTING, tiers: [...ROUTING.tiers] }, budget: BUDGET };
  prepare(node);
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  act(() => root.render(<App bridge={bridge} />));
  cleanUp = () => act(() => root.unmount());
  const all = (selector: string, from: ParentNode = box) => [
    ...from.querySelectorAll<HTMLElement>(selector),
  ];
  const goTo = async (name: string) => {
    act(() =>
      all("nav button")
        .find((one) => one.textContent?.startsWith(name))
        ?.click(),
    );
    await pass(1000);
  };
  /** The cards of notes, in the order of the page. */
  const cards = () =>
    all("main [role=group][aria-label$=note], main [role=group][aria-label='Note in use']");
  const text = (n: number) => cards()[n]?.textContent ?? "";
  const button = (label: string, n: number) =>
    all("button", cards()[n]).find((one) => one.textContent === label);
  /** Without the pause that a user makes. */
  const pressNow = async (label: string, n = 0) => {
    const found = button(label, n);
    if (!found) throw new Error(`no button ${label}`);
    act(() => found.click());
    await pass();
  };
  const press = async (label: string, n = 0) => {
    await pass(600);
    await pressNow(label, n);
  };
  act(() => node.tell({ kind: "node", state: "running" }));
  await goTo("Settings");
  const main = () => all("main")[0]?.textContent ?? "";
  const part = (title: string) =>
    all("main [role=region]").find((one) => one.getAttribute("aria-label") === title)
      ?.textContent ?? "";
  return { node, bridge, all, goTo, cards, text, button, press, pressNow, main, part };
}

describe("the state of the node", () => {
  it("shows the version, the agents, the models and the budget", async () => {
    const { part } = await open();
    expect(part("Your node")).toContain("0.0.0");
    expect(part("Your node")).toContain("They can start here.");
    const models = part("Models and budget");
    expect(models).toContain("On this computerlocal:example-text, from local");
    expect(models).toContain("Small, for most workcloud:example-small, from example");
    expect(models).toContain("$0.13 spent, $1.87 left of $2.00");
    expect(models).toContain("$10.00 spent, nothing left of $10.00");
    expect(models).toMatch(/Starts again on Mon,? 9 Mar/);
    expect(models).toContain("The budget for this week is spent");
  });

  it("names the next step where something is missing", async () => {
    const { node, part, goTo } = await open((node) => {
      node.host = { agents: { status: "unavailable", code: "launcher.no_limits" } };
    });
    expect(part("Your node")).toContain("The node was not started as a service.");
    expect(part("Your node")).toContain("The code is launcher.no_limits.");
    expect(part("Models and budget")).toContain("No model is set up");
    expect(part("Memory")).toContain("There are no notes.");
    expect(part("Rules")).toContain("no rules of your own");

    const none = { limit_usd: null, spent_usd: 0, resets_at: null };
    const week = { ...none, resets_at: "2026-03-09T00:00:00Z" };
    node.host = {
      routing: { ...ROUTING, tiers: [...ROUTING.tiers] },
      budget: { window: none, week },
    };
    await goTo("Ask");
    await goTo("Settings");
    expect(part("Models and budget")).toContain("Paid models are off");
    expect(part("Models and budget")).toContain("Set up models and budgets");
  });

  it("does not show a model that is not set up", async () => {
    const { part } = await open((node) => {
      const [local, small] = ROUTING.tiers;
      const tiers = [{ ...local, model: "local:none" }, small];
      node.host = { ...node.host, routing: { ...ROUTING, tiers } };
    });
    expect(part("Models and budget")).toContain("cloud:example-small");
    expect(part("Models and budget")).not.toContain("none");
  });

  it("C-21 opens the window for the setup and tells it nothing, and says when the setup last changed", async () => {
    const { bridge, all, part } = await open((node) => {
      node.host = { ...node.host, setup_changed_at: "2026-03-01T08:00:00Z" };
    });
    expect(part("Models and budget")).toContain("If that was not you");
    expect(part("Models and budget")).toMatch(/Last changedSun,? 1 Mar/);
    const button = all("button").find((one) => one.textContent === "Set up models and budgets");
    const openSetup = vi.mocked(bridge.openSetup);
    await act(async () => button?.click());
    expect(openSetup.mock.calls).toEqual([[]]);
    expect(part("Models and budget")).not.toContain("The window did not open");
    openSetup.mockRejectedValueOnce("failed");
    await act(async () => button?.click());
    expect(part("Models and budget")).toContain("The window did not open");
  });

  it("keeps what it had while the node is away, and says from when it is", async () => {
    const { node, main, part, button } = await open((node) => void node.note());
    expect(main()).not.toContain("From Mon");
    act(() => node.tell({ kind: "node", state: "not_running" }));
    expect(main()).toContain("Your node is not running");
    expect(main()).toContain("From Mon");
    expect(part("Your node")).toContain("0.0.0");
    expect(button("Use it", 0)?.getAttribute("aria-disabled")).toBe("true");
  });

  it("reads nothing while another place is open, and does not ask all the time", async () => {
    const { node, goTo } = await open();
    const before = node.asked("status").length;
    await pass(28_000);
    expect(node.asked("status").length).toBe(before);
    await pass(2_000);
    expect(node.asked("status").length).toBe(before + 1);
    await goTo("Approvals");
    await pass(120_000);
    expect(node.asked("status").length).toBe(before + 1);
    expect(node.asked("memory.list").length).toBe(before + 1);
  });

  it("an event brings new notes at once, and does not make the node start an agent", async () => {
    const { node, text } = await open();
    const before = node.asked("status").length;
    node.note();
    const params = { run_id: "01JZ0000000000000000000001", end: { outcome: "cancelled" } } as const;
    act(() => node.tell({ kind: "run", event: { method: "run.ended", params } }));
    await pass(100);
    expect(text(0)).toContain("Suggested note");
    expect(node.asked("status").length).toBe(before);
  });

  it("tries again soon after a failure", async () => {
    const { node, part } = await open((node) => {
      node.next["memory.list"] = ["failed"];
    });
    expect(part("Memory")).toContain("Not read yet.");
    node.note();
    await pass(5_000);
    expect(part("Memory")).toContain("Synthetic: likes short answers.");
  });

  it("never says that more is left than there is", () => {
    const part = { limit_usd: 1.1, spent_usd: 1.099, resets_at: null };
    expect(money(part)).toBe("$1.10 spent, less than $0.01 left of $1.10");
    expect(money({ ...part, limit_usd: 0.005, spent_usd: 0 })).toContain("of $0.005");
    expect(money({ ...part, limit_usd: null })).toBe("$1.10 spent, no budget");
  });
});

describe("memory", () => {
  it("C-19 shows the whole text, the agent and the class, suggested notes first, from every page", async () => {
    const long = `${"word ".repeat(800)}end`;
    const { text, cards } = await open((node) => {
      node.page = 2;
      node.note({ state: "active", owner: null, data_class: "shareable" });
      node.note({ state: "active" });
      node.note({ text: long, owner: "day-planner" });
    });
    expect(cards()).toHaveLength(3);
    expect(text(0)).toContain("Suggested note");
    expect(text(0)).toContain(long);
    expect(text(0)).toContain("Day planner (day-planner)");
    expect(text(0)).toContain("only a model on this computer");
    expect(text(1)).toContain("All agents");
    expect(text(1)).toContain("Shareable");
  });

  it("C-19 hidden characters are written as codes, and nothing is markup", async () => {
    const { text, all } = await open((node) => void node.note({ text: "<b>a</b>\u202eb\u200bc" }));
    expect(text(0)).toContain("<b>a</b>\\u202eb\\u200bc");
    expect(all("main b")).toEqual([]);
  });

  it("C-19 puts one note in use, and only the one that was pressed", async () => {
    const { node, text, button, press } = await open((node) => {
      node.note({ text: "First" });
      node.note({ text: "Second" });
    });
    const second = node.notes[1]?.id;
    await press("Use it", 1);
    expect(node.asked("memory.promote")).toEqual([
      { method: "memory.promote", params: { id: second } },
    ]);
    // It has moved under the one that still waits.
    expect(text(0)).toContain("First");
    expect(text(1)).toContain("SecondWho uses it");
    expect(text(1)).toContain("The note is in use");
    expect(button("Use it", 1)).toBeUndefined();
  });

  it("asks before it discards, and a quick second press does nothing", async () => {
    const { node, text, button, press, pressNow, goTo, main } = await open(
      (node) => void node.note(),
    );
    await press("Discard");
    expect(text(0)).toContain("You cannot bring it back.");
    await pressNow("Discard it");
    expect(node.asked("memory.discard")).toEqual([]);
    await press("Keep it");
    expect(button("Discard it", 0)).toBeUndefined();
    await press("Discard");
    await press("Discard it");
    expect(node.asked("memory.discard")).toHaveLength(1);
    expect(text(0)).toContain("The note is discarded");
    expect(button("Discard", 0)).toBeUndefined();
    await goTo("Ask");
    await goTo("Settings");
    expect(main()).toContain("There are no notes.");
  });

  it("a question that was left open is not there any more", async () => {
    const { button, press, goTo } = await open((node) => void node.note());
    await press("Discard");
    await goTo("Ask");
    await goTo("Settings");
    expect(button("Discard it", 0)).toBeUndefined();
    expect(button("Discard", 0)).toBeDefined();
  });

  it("a press right after something moved does nothing", async () => {
    const { node, pressNow, press } = await open((node) => void node.note());
    node.note({ text: "New" });
    act(() => window.dispatchEvent(new Event("focus")));
    await pass();
    await pressNow("Use it", 0);
    expect(node.asked("memory.promote")).toEqual([]);
    await press("Use it", 0);
    expect(node.asked("memory.promote")).toHaveLength(1);
  });

  it("sends one change at a time", async () => {
    let resolve = (_: Result) => {};
    const answer = new Promise<Result>((done) => {
      resolve = done;
    });
    const { node, press, button } = await open((node) => {
      node.note();
      node.note();
      node.next["memory.promote"] = [answer];
    });
    await press("Use it", 0);
    expect(button("Use it", 1)?.getAttribute("aria-disabled")).toBe("true");
    await act(async () => resolve({ status: "ack" }));
    expect(node.asked("memory.promote")).toHaveLength(1);
  });

  it.each([
    ["failed", "did not say whether"],
    ["no_answer", "did not say whether"],
    ["not_running", "Nothing was changed"],
    [{ status: "refused", code: "not_found" }, "Something else changed this note"],
    [{ status: "refused", code: "not_pending", detail: "memory.full" }, "Too many notes"],
    [{ status: "refused", code: "unsupported" }, "The code is unsupported."],
  ] as const)("says what came of it after %o", async (said, expected) => {
    const { text, press } = await open((node) => {
      node.note();
      node.next["memory.promote"] = [said];
    });
    await press("Use it");
    expect(text(0)).toContain(expected);
  });

  it("C-19 a note that is in use already is not called gone", async () => {
    const { node, text, button, press } = await open((node) => void node.note());
    for (const note of node.notes) note.state = "active";
    node.next["memory.promote"] = [{ status: "refused", code: "not_found" }];
    await press("Use it");
    expect(text(0)).toContain("Note in use");
    expect(text(0)).not.toContain("gone");
    expect(button("Discard", 0)).toBeDefined();
  });

  it("a note that an agent removes meanwhile stays, and says so", async () => {
    const { node, text, button } = await open((node) => void node.note());
    node.notes = [];
    await pass(31_000);
    expect(text(0)).toContain("This note is gone");
    expect(button("Use it", 0)).toBeUndefined();
  });
});

describe("agents and rules", () => {
  it("shows what each agent may use and see, and the command that changes them", async () => {
    const { node, part, all } = await open((node) => {
      node.page = 1;
      node.objects = [
        object(1, { kind: "agent", id: "day-planner", body: PLANNER }),
        object(2, { kind: "agent", id: "other", author: "vendor", body: { ...PLANNER, more: 1 } }),
        object(3, { kind: "agent", id: "built-in", author: "vendor", body: BUILT_IN }),
      ] as typeof node.objects;
    });
    const text = part("Agents");
    for (const words of [
      "Day planner",
      "day-planner 1.0.0",
      "Plans one day.",
      "query, solve",
      "run_subagent",
      "Personal data, but nothing private.",
      "changed back by hand",
      "12 steps, $0.05",
      "hn agents add",
      "memory, ask_user",
      "schedule.cpsat",
      "Came with Home Node",
      "cannot read what this agent may do",
    ]) {
      expect(text).toContain(words);
    }
    const inside = all("main [role=region][aria-label=Agents] button");
    expect(inside).toEqual([]);
    expect(new Set(node.calls.map(({ method }) => method))).not.toContain("memory.promote");
  });

  it("C-12 shows the rules, and never a part of one as the whole", async () => {
    const { part } = await open((node) => {
      node.objects = [
        object(1, {
          kind: "permission",
          id: "no-web",
          body: { rules: [{ effect: "deny", tools: ["mcp__web__*"] }] },
        }),
        object(2, {
          kind: "permission",
          id: "careful",
          body: { rules: [{ effect: "ask", risk: ["draft", "reversible"] }] },
        }),
        object(3, {
          kind: "permission",
          id: "later",
          body: { rules: [{ effect: "ask", tools: ["memory"], when: "x" }] },
        }),
      ] as typeof node.objects;
    });
    const text = part("Rules");
    expect(text).toContain("Never allowed: mcp__web__*");
    expect(text).toContain("Asks you first: every tool, only calls of the risk draft, reversible");
    expect(text).toContain("This app cannot read this rule.");
    expect(text).not.toContain("Asks you first: memory");
    expect(text).toContain("hn rules add");
    const rule = { effect: "ask", tools: ["memory"] };
    expect(readRules({ rules: [rule] })).toHaveLength(1);
    for (const body of [
      { rules: "x" },
      { rules: [rule], more: 1 },
      { rules: [{ effect: "ask" }] },
      { rules: [{ effect: "ask", tools: [] }] },
      { rules: [{ ...rule, effect: "later" }] },
    ]) {
      expect(readRules(body)).toBeUndefined();
    }
  });
});
