import { type Drawn, type QueryResult, type Resolved, resolveSurface } from "@hn/spec-runtime";
import { Surface } from "@hn/spec-schema";
import { readFixtureJson } from "@hn/testkit";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SurfaceView, type SurfaceViewProps } from "./index";

vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);

const region = { locale: "en-GB", timeZone: "UTC" };
const result = (data: unknown): QueryResult => ({ data, dataClass: "shareable" });
const RESULTS: Record<string, Record<string, QueryResult>> = {
  today: {
    day: result({
      blocks: [
        { title: "Gym", start: "2026-03-02T16:30:00Z", end: "2026-03-02T17:30:00Z" },
        { block_type: "sleep", start: "2026-03-02T22:00:00Z", end: "2026-03-03T06:00:00Z" },
      ],
    }),
    focus: {
      ...result({ done_minutes: 45, planned_minutes: 120 }),
      staleSince: "2026-03-02T08:00:00Z",
    },
    tasks: result({
      rows: [
        { id: "t1", title: "Pay the rent", due: "2026-03-05T10:00:00Z", effort_minutes: 15 },
        { title: "<img src=x onerror=alert(1)> [here](https://example.com)" },
      ],
    }),
  },
  "approval-card": {
    next: result({
      id: "p1",
      title: "Move the gym to 18:00",
      start: "2026-03-02T18:00:00Z",
      amount: "1500",
      currency: "LKR",
    }),
  },
  "words-only": {},
};

/** `validateSurface` cannot be imported here (C-24); the fixtures pass it in the tests of @hn/validate. */
function resolved(name: string): Extract<Resolved, { ok: true }> {
  const r = resolveSurface(readFixtureJson(`surface/v1/valid/${name}.json`), {
    check: (body) => ({ ok: true, value: Surface.parse(body) }),
    region,
    results: RESULTS[name] ?? {},
  });
  if (!r.ok) throw new Error(JSON.stringify(r.findings));
  return r;
}

let box: HTMLElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  box = document.createElement("div");
  document.body.append(box);
  root = createRoot(box, { onCaughtError: () => {} });
});
afterEach(() => {
  act(() => root.unmount());
  box.remove();
});
const draw = (surface: SurfaceViewProps["surface"], props: Partial<SurfaceViewProps> = {}) =>
  act(() =>
    root.render(
      <SurfaceView
        surface={surface}
        theme="light"
        region={region}
        onCommand={() => {}}
        {...props}
      />,
    ),
  );
const button = (label: string) => {
  const found = box.querySelector<HTMLElement>(`button[aria-label="${label}"]`);
  if (!found) throw new Error(`no button ${label}`);
  return found;
};

describe("SurfaceView", () => {
  // Regenerate with `pnpm --filter @hn/spec-renderer test -u`, and explain the change in the PR.
  describe.each(Object.keys(RESULTS))("the %s fixture", (name) => {
    it.each(["light", "dark"] as const)("%s", async (theme) => {
      draw(resolved(name), { theme });
      const html = box.innerHTML.replaceAll("><", ">\n<");
      await expect(`${html}\n`).toMatchFileSnapshot(`__snapshots__/${name}.${theme}.html.snap`);
    });
  });

  it("C-15 C-29 data is plain text, whatever it holds", () => {
    draw(resolved("today"));
    expect(box.querySelector("img, a, script, iframe")).toBeNull();
    expect(box.textContent).toContain("<img src=x onerror=alert(1)> [here](https://example.com)");
  });

  it("C-13 a button gives its command and arguments to the caller, not its label", () => {
    const onCommand = vi.fn();
    draw(resolved("approval-card"), { onCommand });
    act(() => button("Accept").click());
    expect(onCommand.mock.calls).toEqual([
      [{ key: "accept", command: "accept-plan", args: { plan: "p1", notify: true } }],
    ]);
  });

  it("a row's button names its own row, and one without its argument does nothing", () => {
    const onCommand = vi.fn();
    draw(resolved("today"), { onCommand });
    const [first, second] = box.querySelectorAll<HTMLElement>('button[aria-label="Done"]');
    act(() => first?.click());
    act(() => second?.click());
    expect(onCommand.mock.calls).toEqual([
      [{ key: "tasks/0/task-done", command: "complete-task", args: { task: "t1" } }],
    ]);
    expect(second?.getAttribute("aria-disabled")).toBe("true");
  });

  it("shows that a command runs or did not run, but only on a button that can", () => {
    const onCommand = vi.fn();
    const buttons = { accept: "busy", refuse: "failed" } as const;
    draw(resolved("approval-card"), { onCommand, buttons });
    act(() => button("Accept").click());
    expect(onCommand).not.toHaveBeenCalled();
    act(() => button("Refuse").click());
    expect(onCommand).toHaveBeenCalledTimes(1);
    draw(resolved("today"), { onCommand, buttons: { "tasks/1/task-done": "failed" } });
    expect(box.textContent).not.toContain("did not work");
  });

  it("shows old data with its date and time", () => {
    draw(resolved("today"));
    expect(box.textContent).toContain("As of 02/03/2026 08:00");
  });

  it("puts a notice in the place of a component that fails, and tries again with new data", () => {
    const good = resolved("today");
    const broken = (node: Drawn): Drawn => {
      if (node.component === "Agenda") return { ...node, items: null as never };
      return "children" in node ? { ...node, children: node.children.map(broken) } : node;
    };
    draw({ ...good, root: broken(good.root) });
    expect(box.textContent).toContain("PlanThis part cannot be shown.");
    expect(box.textContent).toContain("Pay the rent");
    draw(good);
    expect(box.textContent).not.toContain("cannot be shown");
    expect(box.textContent).toContain("Gym");
  });
});
