import { readFileSync } from "node:fs";
import type { Window as HappyWindow } from "happy-dom";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../app";
import { falseNode } from "../ask/false-node";
import type { NodeState } from "../bridge";
import type { SurfaceAnswer } from "./day";

vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);

let cleanUp = () => {};
beforeEach(() => {
  vi.useFakeTimers({ now: new Date(2026, 2, 2, 9, 0) });
  (window as unknown as HappyWindow).happyDOM.setViewport({ width: 960, height: 640 });
});
afterEach(() => {
  cleanUp();
  document.body.innerHTML = "";
  vi.useRealTimers();
});
const pass = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms));

/** The one that ships. Its version is not part of the body. */
const { version: _, ...BODY } = JSON.parse(
  readFileSync(`${import.meta.dirname}/../../../../packs/core/surfaces/today.json`, "utf8"),
);
const at = (hour: number) => new Date(2026, 2, 2, hour, 30).toISOString();
const BLOCK = { start: at(10), end: at(11), title: "Write the report", block_type: "task" };

function today(plan: object[], more: { body?: unknown; tasks?: object[] } = {}): SurfaceAnswer {
  const result = (rows: object[]) => ({
    data: { rows },
    data_class: "local_only" as const,
    as_of: new Date().toISOString(),
  });
  return {
    status: "surface",
    id: "today",
    version: "1.0.0",
    body: more.body ?? BODY,
    results: { plan: result(plan), events: result([]), tasks: result(more.tasks ?? []) },
  };
}

/** The app opens on Today. */
async function open(surface: SurfaceAnswer | undefined = today([BLOCK])) {
  const { node, bridge } = falseNode();
  node.surface = surface;
  return draw(node, bridge);
}
type Made = ReturnType<typeof falseNode>;
async function draw(node: Made["node"], bridge: Made["bridge"]) {
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box, { onCaughtError: () => {} });
  act(() => root.render(<App bridge={bridge} />));
  cleanUp = () => act(() => root.unmount());
  const all = (selector: string) => [...box.querySelectorAll<HTMLElement>(selector)];
  const tell = async (state: NodeState) => {
    act(() => node.tell({ kind: "node", state }));
    await pass();
  };
  const press = async (label: string) => {
    act(() =>
      all("button")
        .find((one) => one.textContent === label)
        ?.click(),
    );
    await pass();
  };
  await tell("running");
  const text = () => all("main")[0]?.textContent ?? "";
  const reads = () => node.asked("surface.read").length;
  return { node, all, tell, press, text, reads };
}

describe("Today", () => {
  it("draws the surface of hostd, with its parts and its words", async () => {
    const { node, all, text } = await open();
    expect(node.asked("surface.read")[0]?.params).toEqual({ id: "today" });
    expect(all("h1").map((one) => one.textContent)).toEqual([
      "Today",
      "Plan",
      "Shifts and appointments",
      "Open tasks",
    ]);
    expect(text()).toContain("10:30–11:30");
    expect(text()).toContain("Write the report");
    expect(text()).toContain("No shifts or appointments.");
    expect(text()).not.toContain("Nothing is planned yet");
    cleanUp();
    const title = "Another title";
    expect(
      (await open(today([BLOCK], { body: { ...BODY, title } }))).all("h1")[0]?.textContent,
    ).toBe(title);
  });

  it("C-29 shows the text of a record as it is", async () => {
    const title = '<img src=x onerror="alert(1)"> [link](https://example.test) **bold**';
    const { all, text } = await open(today([{ ...BLOCK, title }], { tasks: [{ title }] }));
    expect(text().split(title)).toHaveLength(3);
    expect(all("main img, main a, main b, main strong")).toEqual([]);
  });

  it("says how to begin when nothing is planned, and opens Ask", async () => {
    const { node, text, press, all } = await open(today([]));
    expect(text()).toContain(
      "Tell Ask about your shifts and appointments. Then ask it for a plan.",
    );
    // The surface chooses the names.
    const { plan, ...queries } = BODY.queries;
    const other = JSON.parse(JSON.stringify(BODY).replace("/plan/rows", "/day/rows"));
    const renamed = today([], { body: { ...other, queries: { ...queries, day: plan } } });
    const { plan: rows, ...results } = renamed.results;
    node.surface = { ...renamed, results: { ...results, day: rows as NonNullable<typeof rows> } };
    act(() => void window.dispatchEvent(new Event("focus")));
    await pass();
    expect(text()).toContain("Nothing is planned yet");
    await press("Open Ask");
    expect(all("[aria-current=page]")[0]?.textContent).toBe("Ask");
  });

  it.each([
    ["an unknown component", { ...BODY, components: [{ component: "Script", id: "today" }] }],
    ["a missing part", { ...BODY, components: BODY.components.slice(0, -1) }],
    ["no surface", null],
  ])("C-15 draws nothing of a surface with %s", async (_, body) => {
    const { text } = await open({ ...today([BLOCK]), body });
    expect(text()).toContain("Today cannot be shown");
    expect(text()).not.toContain("Write the report");
    expect(text()).not.toContain("Open tasks");
  });

  it("asks again when a run ends, waits or goes on after a tool, and not at each step", async () => {
    const { node, text, reads } = await open();
    const { run } = node.start("Plan my day");
    act(() => node.step(run, { kind: "tool", tool: "propose" }));
    await pass();
    expect(reads()).toBe(1);
    node.surface = today([{ ...BLOCK, title: "Planned by the agent" }]);
    act(() => node.step(run, { kind: "model" }));
    await pass();
    expect(reads()).toBe(2);
    expect(text()).toContain("Planned by the agent");
    act(() => node.end({ outcome: "completed" }));
    await pass();
    expect(reads()).toBe(3);
  });

  it("asks again when the user comes back from Approvals, and not while it is not seen", async () => {
    const { node, text, press, reads } = await open();
    await press("Approvals");
    const { run } = node.start("Plan my day");
    act(() => node.step(run, { kind: "model" }));
    await pass(120_000);
    expect(reads()).toBe(1);
    node.surface = today([{ ...BLOCK, title: "Approved" }]);
    await press("Today");
    expect(reads()).toBe(2);
    expect(text()).toContain("Approved");
  });

  it("asks again when the window comes to the front", async () => {
    const { reads } = await open();
    await pass(600_000);
    expect(reads()).toBe(1);
    act(() => void window.dispatchEvent(new Event("focus")));
    await pass();
    expect(reads()).toBe(2);
    act(() => void document.dispatchEvent(new Event("visibilitychange")));
    await pass();
    expect(reads()).toBe(3);
  });

  it("asks again at midnight, and once", async () => {
    const { reads } = await open();
    await pass(15 * 3_600_000 - 1);
    expect(reads()).toBe(1);
    await pass(1);
    expect(reads()).toBe(2);
    await pass(3_600_000);
    expect(reads()).toBe(2);
  });

  it("finds out about the new day when the computer slept over midnight", async () => {
    const { reads } = await open();
    // The clock goes on and the timers do not.
    vi.setSystemTime(new Date(2026, 2, 3, 7, 0));
    await pass(60_000);
    expect(reads()).toBe(2);
  });

  it("keeps what it had while hostd is away, says from when, and goes on", async () => {
    const { node, text, tell, reads } = await open(today([]));
    await tell("not_running");
    await pass(3_600_000);
    expect(reads()).toBe(1);
    expect(text()).toContain("Nothing is planned.");
    // Ask could not do it now.
    expect(text()).not.toContain("Open Ask");
    expect(text()).toMatch(/This is from Mon,? 2 Mar,? 09:00\./);
    expect(text()).toContain("Your node is not running");
    node.surface = today([BLOCK]);
    await tell("running");
    expect(text()).toContain("Write the report");
    expect(text()).not.toContain("This is from");
  });

  it.each([
    ["failed", "Today could not be read"],
    [{ status: "refused", code: "too_large" }, "There is too much for one page"],
    [{ status: "refused", code: "not_found" }, "Your node has no page for today"],
  ] as const)("keeps what it had after %j, and tries again", async (next, says) => {
    const { node, text } = await open();
    node.next["surface.read"] = [next];
    act(() => void window.dispatchEvent(new Event("focus")));
    await pass();
    expect(text()).toContain("Write the report");
    expect(text()).toContain("This is from");
    expect(text()).toContain(says);
    await pass(typeof next === "string" ? 5_000 : 60_000);
    expect(text()).not.toContain(says);
    expect(text()).not.toContain("This is from");
  });

  it("says that yesterday's plan is old until the new one is there", async () => {
    const { node, text } = await open();
    vi.setSystemTime(new Date(2026, 2, 3, 7, 0));
    node.next["surface.read"] = [new Promise(() => {})];
    act(() => void window.dispatchEvent(new Event("focus")));
    await pass();
    expect(text()).toContain("Write the report");
    expect(text()).toMatch(/This is from Mon,? 2 Mar/);
  });

  it("waits without a notice for the read of a page before it", async () => {
    const { node, bridge } = falseNode();
    node.surface = today([BLOCK]);
    node.next["surface.read"] = ["busy"];
    const { text } = await draw(node, bridge);
    expect(text()).toBe("Today");
    await pass(5_000);
    expect(text()).toContain("Write the report");
  });

  it("does not try again by itself while the window is hidden", async () => {
    const { node, reads } = await open();
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    node.next["surface.read"] = ["failed"];
    act(() => void document.dispatchEvent(new Event("visibilitychange")));
    await pass(600_000);
    expect(reads()).toBe(2);
    hidden.mockRestore();
    act(() => void document.dispatchEvent(new Event("visibilitychange")));
    await pass();
    expect(reads()).toBe(3);
  });

  it("has one request open at a time, and asks once more for what happened meanwhile", async () => {
    const { node, text, reads } = await open();
    let answer = (_: SurfaceAnswer) => {};
    node.next["surface.read"] = [
      new Promise((resolve) => {
        answer = resolve;
      }),
    ];
    const comeBack = () => act(() => void window.dispatchEvent(new Event("focus")));
    comeBack();
    comeBack();
    comeBack();
    await pass();
    expect(reads()).toBe(2);
    node.surface = today([{ ...BLOCK, title: "The later one" }]);
    answer(today([BLOCK]));
    await pass();
    expect(reads()).toBe(3);
    expect(text()).toContain("The later one");
  });

  it("C-13 only reads", async () => {
    const { node, press } = await open(today([]));
    await press("Open Ask");
    await press("Today");
    const methods = new Set(node.calls.map(({ method }) => method));
    expect([...methods].filter((method) => !/\.(list|read)$|^status$/.test(method))).toEqual([]);
  });
});
