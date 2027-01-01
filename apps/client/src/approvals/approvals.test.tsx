import type { Window as HappyWindow } from "happy-dom";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../app";
import { falseNode } from "../ask/false-node";
import type { Result } from "../bridge";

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

const PAGE = { tool: "mcp__notes__create_page", args: { title: "Synthetic page" } } as const;
const RECORD = "01000000000000000000000001";
const proposal = (more: object = {}) => ({
  summary: "Moves the report.",
  changes: [
    {
      op: "update",
      type: "task",
      id: RECORD,
      fields: { title: "New title" },
      reason: "You asked for it.",
      based_on: [],
    },
  ],
  records: { [RECORD]: { type: "task", name: '"Report"', old: { title: '"Old title"' } } },
  is_stale: false,
  ...more,
});

/** The app with a node that runs, on the place of this name. */
async function open(prepare = (_: ReturnType<typeof falseNode>) => {}, place = "Approvals") {
  const made = falseNode();
  const { node, bridge } = made;
  prepare(made);
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  act(() => root.render(<App bridge={bridge} />));
  cleanUp = () => act(() => root.unmount());
  const all = (selector: string, from: ParentNode = box) => [
    ...from.querySelectorAll<HTMLElement>(selector),
  ];
  const calls = () => all("main [role=group][aria-label*=wants]");
  const button = (label: string, call?: number) => {
    const from = call === undefined ? box : calls()[call];
    return all("button", from).find((one) => one.textContent === label);
  };
  const press = async (label: string, call?: number) => {
    const found = button(label, call);
    if (!found) throw new Error(`no button ${label}`);
    act(() => found.click());
    await pass();
  };
  const goTo = async (name: string) => {
    act(() =>
      all("nav button")
        .find((one) => one.textContent?.startsWith(name))
        ?.click(),
    );
    await pass(1000);
  };
  act(() => node.tell({ kind: "node", state: "running" }));
  await goTo(place);
  const main = () => all("main")[0]?.textContent ?? "";
  const nav = () => all("nav")[0]?.textContent ?? "";
  const text = (call: number) => calls()[call]?.textContent ?? "";
  return { node, all, calls, button, press, goTo, main, nav, text };
}

describe("what waits", () => {
  it("shows the agent, the tool, the risk, the reason and all arguments", async () => {
    const args = { title: "Synthetic page", text: "word ".repeat(2000), tags: ["a", { b: null }] };
    const { text, main } = await open(({ node }) => {
      node.waitsForApproval({ ...PAGE, args, agent: "day-planner", reason: "A rule says so." });
    });
    expect(text(0)).toContain("Day planner wants to use create_page of notes");
    for (const part of ["day-planner", PAGE.tool, "can be changed back", "A rule says so."]) {
      expect(text(0)).toContain(part);
    }
    expect(text(0)).toContain(JSON.stringify(args, null, 2));
    expect(main()).not.toContain("Nothing waits");
  });

  it("says when nothing waits", async () => {
    const { main, nav } = await open();
    expect(main()).toContain("Nothing waits for your yes or no.");
    expect(nav()).toBe("TodayAskApprovalsSettings");
  });

  it("the number stands beside the name, from every place, and goes on without an event", async () => {
    const screen = await open(({ node }) => void node.waitsForApproval(PAGE), "Today");
    const { node, nav, all } = screen;
    expect(nav()).toBe("TodayAskApprovals1Settings");
    node.approvals.push({ ...PAGE, id: RECORD, run_id: RECORD, agent: "a", risk: "read" });
    await pass(15_000);
    expect(nav()).toBe("TodayAskApprovals2Settings");
    expect(all("nav [role=img]").map((one) => one.getAttribute("aria-label"))).toEqual(["2 wait"]);
    node.approvals = [];
    await pass(15_000);
    expect(nav()).toBe("TodayAskApprovalsSettings");
  });

  it("shows a Proposal change by change, and marks the words of the agent", async () => {
    const { text } = await open(({ node }) => {
      node.waitsForApproval({ args: proposal() });
    });
    expect(text(0)).toContain("Main agent wants to change your records");
    expect(text(0)).toContain('in its own words"Moves the report."');
    expect(text(0)).toContain(`1. Change the task "Report" (${RECORD})`);
    expect(text(0)).toContain('title was"Old title"title becomes"New title"');
    expect(text(0)).toContain('Why, in the agent\'s own words"You asked for it."');
    expect(text(0)).not.toContain("is_stale");
  });

  it("C-13 characters that hide something are written as codes, and nothing is markup", async () => {
    const title = "<b>a</b>\u202eb\u200b\u00a0c";
    const { text, all } = await open(({ node }) => {
      node.waitsForApproval({ ...PAGE, args: { title } });
      const [change] = proposal().changes;
      node.waitsForApproval({ args: proposal({ changes: [{ ...change, reason: title }] }) });
    });
    for (const n of [0, 1]) expect(text(n)).toContain("<b>a</b>\\u202eb\\u200b\\u00a0c");
    expect(all("main b")).toEqual([]);
  });

  it("a high risk has words of its own and a frame, and the others have not", async () => {
    const { text, calls } = await open(({ node }) => {
      node.waitsForApproval({ ...PAGE, risk: "irreversible" });
      node.waitsForApproval(PAGE);
    });
    expect(text(0)).toContain("Cannot be undone");
    expect(text(1)).not.toContain("Cannot be undone");
    const [high, other] = calls().map(({ parentElement: frame }) => frame?.getAttribute("style"));
    expect(high).not.toBe(other);
  });
});

describe("yes and no", () => {
  const two = ({ node }: ReturnType<typeof falseNode>) => {
    node.waitsForApproval(PAGE);
    node.waitsForApproval({ ...PAGE, args: { title: "Another page" } });
  };

  it.each([
    ["Yes", "approved", "You said yes"],
    ["No", "rejected", "You said no"],
  ])("C-13 %s decides this call and no other", async (label, decision, says) => {
    const { node, press, text, nav, button } = await open(two);
    const [first, second] = node.approvals.map(({ id }) => id);
    await press(label, 1);
    expect(node.asked("approval.decide").map(({ params }) => params)).toEqual([
      { approval_id: second, decision },
    ]);
    expect(text(1)).toContain(says);
    expect(button("Yes", 1)).toBeUndefined();
    expect(node.approvals.map(({ id }) => id)).toEqual([first]);
    expect(nav()).toContain("Approvals1");
  });

  it("C-13 there is no yes to all, and no button has the focus", async () => {
    const { all } = await open(two);
    const labels = all("main button").map((one) => one.textContent);
    expect(labels).toEqual(["Yes", "No", "Yes", "No"]);
    expect(document.activeElement).toBe(document.body);
  });

  it("C-13 a key outside a button decides nothing", async () => {
    const { node, all } = await open(two);
    for (const key of ["Enter", " ", "y"]) {
      for (const target of [document.body, ...all("main, main [role=group]")]) {
        act(() => void target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true })));
      }
    }
    await pass();
    expect(node.asked("approval.decide")).toEqual([]);
  });

  it("what is decided or gone keeps its place until the user leaves, and what is new comes last", async () => {
    const { node, calls, press, text, goTo } = await open(two);
    await press("Yes", 0);
    node.approvals = [];
    node.waitsForApproval({ ...PAGE, args: { title: "A third page" } });
    await pass(1000);
    expect(calls()).toHaveLength(3);
    expect(text(0)).toContain("You said yes");
    expect(text(1)).toContain("Another page");
    expect(text(1)).toContain("Nothing was done from here");
    expect(text(2)).toContain("A third page");
    await goTo("Today");
    await goTo("Approvals");
    expect(calls()).toHaveLength(1);
    expect(text(0)).toContain("A third page");
  });

  it("C-13 a press right after the list has changed decides nothing", async () => {
    const { node, press } = await open(two);
    node.waitsForApproval(PAGE);
    await pass();
    await press("Yes", 0);
    expect(node.asked("approval.decide")).toEqual([]);
    await pass(500);
    await press("Yes", 0);
    expect(node.asked("approval.decide")).toHaveLength(1);
  });

  it("C-13 one decision at a time, and a second press sends nothing", async () => {
    const { node, press, button } = await open(two);
    let done = (_: Result) => {};
    node.next["approval.decide"] = [
      new Promise<Result>((resolve) => {
        done = resolve;
      }),
    ];
    await press("Yes", 0);
    for (const [label, call] of [
      ["Yes", 0],
      ["No", 0],
      ["Yes", 1],
    ] as const) {
      expect(button(label, call)?.getAttribute("aria-disabled")).toBe("true");
      await press(label, call);
    }
    done({ status: "started", run_id: RECORD });
    await pass();
    expect(node.asked("approval.decide")).toHaveLength(1);
  });

  it("the run goes on, and its answer is in Ask", async () => {
    const { node, press, main } = await open((made) => {
      made.node.has("Later question");
      made.node.start("Make a page");
      made.node.waitsForApproval(PAGE);
      // Another conversation came after it.
      made.node.conversations.reverse();
    });
    await press("Yes");
    node.end({
      outcome: "completed",
      answer: { text: "The page is there.", data_class: "local_only", written_by: "model" },
    });
    await pass();
    await press("Open Ask");
    await pass();
    expect(main()).toContain("Make a page");
    expect(main()).toContain("The page is there.");
    expect(main()).not.toContain("Later question");
  });
});

describe("when nothing was done", () => {
  it("C-13 a record that changed since the user read it sends no yes", async () => {
    const { node, press, text } = await open(({ node }) => {
      node.waitsForApproval({ args: proposal() });
    });
    const [waits] = node.approvals;
    if (waits) node.approvals = [{ ...waits, args: proposal({ is_stale: true }) }];
    await press("Yes");
    expect(node.asked("approval.decide")).toEqual([]);
    expect(text(0)).toContain("Nothing was done. Read it again");
    expect(text(0)).toContain("A yes changes nothing now");
    await pass(500);
    await press("Yes");
    expect(node.asked("approval.decide")).toHaveLength(1);
    expect(text(0)).toContain("nothing was changed");
  });

  it("an approval that is used or closed says so", async () => {
    const { node, press, text } = await open(({ node }) => {
      node.waitsForApproval(PAGE);
      node.waitsForApproval(PAGE);
    });
    node.next["approval.decide"] = [{ status: "refused", code: "not_pending" }];
    await press("Yes", 0);
    node.approvals = [];
    await pass(500);
    expect(text(0)).toContain("Nothing was done from here");
    await press("Yes", 1).catch(() => {});
    await pass(5000);
    expect(text(1)).toContain("Nothing was done from here");
    expect(node.asked("approval.decide")).toHaveLength(1);
  });

  it.each<[string, Result | string, string]>([
    ["works on another question", { status: "refused", code: "busy" }, "Nothing was decided"],
    ["has no model", { status: "refused", code: "no_routing" }, "Set up models and budgets"],
    ["is not there", "not_running", "Nothing was done"],
    ["is stopping", { status: "refused", code: "stopping" }, "Nothing was decided"],
    ["fails", "failed", "Nothing was decided"],
    ["does not answer", "no_answer", "Nothing was decided"],
  ])("a node that %s leaves the decision open", async (_name, next, says) => {
    const { node, press, text, nav } = await open(({ node }) => {
      node.waitsForApproval(PAGE);
    });
    node.next["approval.decide"] = [next];
    await press("Yes");
    expect(text(0)).toContain(says);
    expect(nav()).toContain("Approvals1");
    await pass(500);
    await press("No");
    expect(text(0)).toContain("You said no");
  });

  it.each<[string, Result | string]>([
    ["stops", { status: "refused", code: "stopping" }],
    ["fails", "failed"],
    ["does not answer", "no_answer"],
  ])(
    "C-13 a node that %s may have the decision, and nothing says that it was not made",
    async (_name, next) => {
      const { node, press, text } = await open(({ node }) => {
        node.waitsForApproval(PAGE);
      });
      node.next["approval.decide"] = [next];
      const list: Result = { status: "approvals", items: [...node.approvals], more: false };
      node.next["approval.list"] = [list, "no_answer", "no_answer"];
      node.approvals = [];
      await press("Yes");
      expect(text(0)).toContain("did not say whether it has your yes");
      expect(text(0)).not.toContain("Nothing was");
      await pass(15_000);
      expect(text(0)).toContain("it probably has");
    },
  );

  it("C-13 without the list that comes before a yes, nothing was sent", async () => {
    const { node, press, text } = await open(({ node }) => {
      node.waitsForApproval(PAGE);
    });
    node.next["approval.list"] = ["no_answer"];
    await press("Yes");
    expect(node.asked("approval.decide")).toEqual([]);
    expect(text(0)).toContain("Your decision was not sent");
  });

  it("C-13 a second press does not end the doubt about the first", async () => {
    const { node, press, text } = await open(({ node }) => {
      node.waitsForApproval(PAGE);
    });
    const stopping: Result = { status: "refused", code: "stopping" };
    const list: Result = { status: "approvals", items: [...node.approvals], more: false };
    node.next["approval.decide"] = [stopping];
    node.next["approval.list"] = [list, stopping, stopping, stopping, stopping];
    node.approvals = [];
    await press("Yes");
    await pass(500);
    await press("No");
    expect(text(0)).toContain("did not say whether it has your yes");
    expect(text(0)).not.toContain("Nothing was");
    await pass(15_000);
    expect(text(0)).toContain("it probably has");
    expect(node.asked("approval.decide")).toHaveLength(1);
  });

  it("C-13 a call that still waits after its decision was not kept, and can be decided again", async () => {
    const { node, press, text, nav } = await open(({ node }) => {
      node.waitsForApproval(PAGE);
    });
    node.next["approval.decide"] = [{ status: "refused", code: "agents_unavailable" }];
    await press("Yes");
    expect(text(0)).toContain("Nothing was decided");
    expect(nav()).toContain("Approvals1");
    await pass(500);
    await press("No");
    expect(text(0)).toContain("You said no");
  });

  it("C-13 a decision that the node kept over a restart is not called undone", async () => {
    const { node, press, text } = await open(({ node }) => {
      node.waitsForApproval(PAGE);
    });
    node.next["approval.decide"] = [{ status: "refused", code: "agents_unavailable" }];
    const list: Result = { status: "approvals", items: [...node.approvals], more: false };
    node.next["approval.list"] = [list];
    node.approvals = [];
    await press("Yes");
    act(() => node.tell({ kind: "node", state: "not_running" }));
    act(() => node.tell({ kind: "node", state: "running" }));
    await pass(1000);
    expect(text(0)).toContain("goes on with it by itself");
    await press("Try again");
    expect(text(0)).toContain("had your decision already");
    expect(text(0)).not.toContain("Nothing was done");
  });

  it("without an answer, a call that waits no more probably has the decision", async () => {
    const { node, press, text } = await open(({ node }) => {
      node.waitsForApproval(PAGE);
    });
    node.next["approval.decide"] = ["no_answer"];
    const list: Result = { status: "approvals", items: [...node.approvals], more: false };
    node.next["approval.list"] = [list];
    node.approvals = [];
    await press("Yes");
    expect(text(0)).toContain("it probably has");
  });

  it("a decision that no agent took can be given again, and only that one", async () => {
    const { node, press, text, button } = await open(({ node }) => {
      node.waitsForApproval(PAGE);
    });
    const [waits] = node.approvals;
    node.next["approval.decide"] = [{ status: "refused", code: "agents_unavailable" }];
    // hostd has it, so it does not wait any more.
    const list: Result = { status: "approvals", items: [...node.approvals], more: false };
    node.next["approval.list"] = [list];
    node.approvals = [];
    await press("Yes");
    await pass(5000);
    expect(text(0)).toContain("no agent could start");
    expect(button("No")).toBeUndefined();
    node.next["approval.decide"] = [{ status: "started", run_id: RECORD }];
    await press("Try again");
    expect(node.asked("approval.decide").map(({ params }) => params)).toEqual(
      Array(2).fill({ approval_id: waits?.id, decision: "approved" }),
    );
    expect(text(0)).toContain("You said yes");
  });

  it("nothing can be decided while the node is away", async () => {
    const { node, button, main } = await open(({ node }) => {
      node.waitsForApproval(PAGE);
    });
    act(() => node.tell({ kind: "node", state: "not_running" }));
    await pass();
    expect(button("Yes")?.getAttribute("aria-disabled")).toBe("true");
    expect(main()).toContain("Your node is not running");
    const before = node.calls.length;
    await pass(60_000);
    expect(node.calls).toHaveLength(before);
  });
});
