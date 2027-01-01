import type { Window as HappyWindow } from "happy-dom";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App, PLACES } from "./app";
import type { Bridge, NodeState, Notice } from "./bridge";
import { TROUBLE } from "./node";

vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);

const { happyDOM } = window as unknown as HappyWindow;

let cleanUp = () => {};
afterEach(() => {
  cleanUp();
  document.body.innerHTML = "";
  happyDOM.settings.device.prefersColorScheme = "light";
});

function draw({
  width = 960,
  scheme = "light",
  bridge,
}: {
  width?: number;
  scheme?: string;
  bridge?: Bridge;
} = {}) {
  happyDOM.settings.device.prefersColorScheme = scheme;
  happyDOM.setViewport({ width, height: 640 });
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  act(() => root.render(<App bridge={bridge} />));
  cleanUp = () => act(() => root.unmount());
  const all = (selector: string) => [...box.querySelectorAll<HTMLElement>(selector)];
  const one = (selector: string) => {
    const [found, ...more] = all(selector);
    if (!found || more.length > 0) throw new Error(`${more.length} more of ${selector}`);
    return found;
  };
  return { box, all, one, tabs: () => all("nav button") };
}

describe("the app", () => {
  it("has the four places, and opens Today", () => {
    const { one, tabs } = draw();
    expect(PLACES.map(({ name }) => name)).toEqual(["Today", "Ask", "Approvals", "Settings"]);
    expect(tabs().map((tab) => tab.textContent)).toEqual(PLACES.map(({ name }) => name));
    expect(one("[aria-current=page]").textContent).toBe("Today");
    expect(one("main").getAttribute("aria-label")).toBe("Today");
  });

  it("opens each place, with its name as the heading", () => {
    const { one, tabs } = draw();
    PLACES.forEach(({ name, empty }, at) => {
      act(() => tabs()[at]?.click());
      expect(one("[aria-current=page]").textContent).toBe(name);
      const main = one("main");
      expect(main.getAttribute("aria-label")).toBe(name);
      expect(one("h1").textContent).toBe(name);
      expect(main.textContent).toContain(empty);
    });
  });

  it("works from the keyboard, and shows where the focus is", () => {
    const { one, tabs } = draw();
    const ask = tabs()[1] as HTMLElement;
    expect(tabs().every((tab) => tab.tabIndex === 0)).toBe(true);
    act(() => ask.focus());
    expect(ask.style.outlineStyle).toBe("solid");
    // The browser itself turns Enter and the space bar on a button into a click.
    expect(ask.tagName).toBe("BUTTON");
    act(() => ask.click());
    expect(one("[aria-current=page]").textContent).toBe("Ask");
    expect(document.activeElement).toBe(ask);
  });

  it("says that it is an unsigned test build", () => {
    expect(draw().box.textContent).toContain("Unsigned test build");
  });

  it("follows the light or dark setting of the system", () => {
    const { box } = draw({ scheme: "dark" });
    const dark = box.innerHTML;
    cleanUp();
    expect(draw().box.innerHTML).not.toBe(dark);
  });

  it("says what is wrong with the node and what to do, in each place, until it runs", () => {
    let hear = (_: Notice) => {};
    const bridge: Bridge = {
      request: () => Promise.reject("not_running"),
      listen: (listener) => {
        hear = listener;
      },
      openSetup: async () => {},
    };
    const { one, tabs } = draw({ bridge });
    const tell = (state: NodeState) => act(() => hear({ kind: "node", state }));
    // Nothing before it is known.
    expect(one("[role=status]").textContent).toBe("");
    for (const [state, [title, next]] of Object.entries(TROUBLE)) {
      tell(state as NodeState);
      expect(one("[role=status]").textContent).toBe(title + next);
    }
    tell("too_old");
    act(() => tabs()[1]?.click());
    expect(one("[role=status]").textContent).toContain("has to start again");
    tell("running");
    expect(one("[role=status]").textContent).toBe("");
  });
});
