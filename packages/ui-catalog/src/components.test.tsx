import { UI_CATALOG, type UiComponentName, type UiState, UiTone } from "@hn/spec-schema";
import { THEME_NAMES, type ThemeName, themes } from "@hn/tokens";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import source from "./components.tsx?raw";
import {
  Agenda,
  Badge,
  Button,
  Card,
  COMPONENTS,
  List,
  Progress,
  Section,
  Stack,
  Stat,
  Text,
  Themed,
} from "./index";

vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);

let cleanUp: (() => void) | undefined;
afterEach(() => {
  cleanUp?.();
  cleanUp = undefined;
});

function draw(node: ReactNode, theme: ThemeName = "light"): HTMLElement {
  cleanUp?.();
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  act(() => root.render(<Themed name={theme}>{node}</Themed>));
  cleanUp = () => {
    act(() => root.unmount());
    box.remove();
  };
  return box;
}
const find = (box: HTMLElement, selector: string) => {
  const found = box.querySelector<HTMLElement>(selector);
  if (!found) throw new Error(`no ${selector} in ${box.innerHTML}`);
  return found;
};

/** One of each component, in any state and tone. */
const samples: Record<UiComponentName, (state: UiState, tone: UiTone) => ReactNode> = {
  Stack: () => (
    <Stack gap="s">
      <Text text="Hello" />
    </Stack>
  ),
  Section: () => (
    <Section title="Open tasks">
      <Text text="Hello" />
    </Section>
  ),
  Card: (state, tone) => (
    <Card title="Gym" state={state} asOf={asOf(state)} tone={tone}>
      <Text text="At 16:30" />
    </Card>
  ),
  List: (state) => (
    <List empty="Nothing to do." state={state} asOf={asOf(state)} more={2}>
      <Text text="Pay rent" />
      <Text text="Pack" />
    </List>
  ),
  Text: (state, tone) => <Text text="Hello" state={state} asOf={asOf(state)} tone={tone} />,
  Badge: (state, tone) => <Badge text="Due" state={state} asOf={asOf(state)} tone={tone} />,
  Stat: (state, tone) => (
    <Stat label="Open" value="5" unit="tasks" state={state} asOf={asOf(state)} tone={tone} />
  ),
  Progress: (state, tone) => (
    <Progress
      label="Focus"
      value={45}
      max={120}
      text="45 / 120"
      state={state}
      asOf={asOf(state)}
      tone={tone}
    />
  ),
  Agenda: (state) => (
    <Agenda
      empty="Nothing is planned."
      items={[{ key: "a", start: "16:30", end: "17:30", title: "Gym" }, { key: "b" }]}
      state={state}
      asOf={asOf(state)}
    />
  ),
  Button: (state) => (
    <Stack>
      <Button label="Accept" emphasis="primary" state={state} onPress={() => {}} />
      <Button label="Refuse" state={state} onPress={() => {}} />
      <Button label="Later" emphasis="quiet" state={state} onPress={() => {}} />
    </Stack>
  ),
};
const asOf = (state: UiState) => (state === "stale" ? "08:00" : undefined);

const cases = THEME_NAMES.flatMap((theme) =>
  Object.values(UI_CATALOG).flatMap(({ component, states }) =>
    states.map((state) => ({ theme, component, state })),
  ),
);

/** react-native-web writes styles that are not from a StyleSheet onto the element. */
const styleOf = (
  element: Element,
  property: "color" | "backgroundColor" | "borderTopColor" | "borderLeftColor" | "outlineStyle",
) => (element as HTMLElement).style[property];
type Rgb = [number, number, number];
function rgb(color: string): Rgb | undefined {
  const parts = /^rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)$/.exec(color);
  if (!parts || Number(parts[4] ?? 1) === 0) return undefined;
  return [Number(parts[1]), Number(parts[2]), Number(parts[3])];
}
const hex = (color: Rgb) => `#${color.map((c) => c.toString(16).padStart(2, "0")).join("")}`;
const fromHex = (color: string): Rgb =>
  [1, 3, 5].map((at) => Number.parseInt(color.slice(at, at + 2), 16)) as Rgb;
function luminance(color: Rgb): number {
  const [r = 0, g = 0, b = 0] = color.map((part) => {
    const c = part / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a: Rgb, b: Rgb): number {
  const [x, y] = [luminance(a), luminance(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}
/** The text elements of a drawing with their colour, and the colour behind them; undefined: that of the page. */
function textsOf(box: HTMLElement) {
  return [...box.querySelectorAll("*")]
    .filter((e) => [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent?.trim()))
    .map((element) => {
      const color = rgb(styleOf(element, "color") ?? "");
      let behind: Rgb | undefined;
      for (let at: Element | null = element; at && at !== box && !behind; at = at.parentElement) {
        behind = rgb(styleOf(at, "backgroundColor") ?? "");
      }
      return { text: element.textContent, color, behind };
    });
}

describe("the components of the catalog", () => {
  it("are the ones of homenode.core@1", () => {
    expect(Object.keys(COMPONENTS)).toEqual(Object.keys(UI_CATALOG));
  });

  it.each(cases)("$component, $state, $theme: text is AA on what is behind it", (c) => {
    const { surface } = themes[c.theme].color;
    for (const tone of UiTone.options) {
      const texts = textsOf(draw(samples[c.component](c.state, tone), c.theme));
      expect(texts.length).toBeGreaterThan(0);
      for (const { text, color, behind } of texts) {
        if (!color) throw new Error(`no colour for ${text}`);
        for (const back of behind ? [behind] : Object.values(surface).map(fromHex)) {
          expect(
            contrast(color, back),
            `${text} in ${hex(color)} on ${hex(back)}`,
          ).toBeGreaterThanOrEqual(4.5);
        }
      }
    }
  });

  it.each(cases)("$component, $state, $theme: every colour is a token", (c) => {
    const { color } = themes[c.theme];
    const tokens = Object.values(color).flatMap((group) => Object.values(group));
    const box = draw(samples[c.component](c.state, "warning"), c.theme);
    const properties = ["color", "backgroundColor", "borderTopColor", "borderLeftColor"] as const;
    const used = [...box.querySelectorAll("*")].flatMap((e) =>
      properties.flatMap((p) => rgb(styleOf(e, p) ?? "") ?? []),
    );
    expect(used.length % 3).toBe(0);
    for (let n = 0; n < used.length; n += 3) {
      expect(tokens).toContain(hex(used.slice(n, n + 3) as Rgb));
    }
  });

  it("sizes and distances are tokens: the source holds no colour and no number for a style", () => {
    expect(source).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(/i);
    expect(source).not.toMatch(/(?:width|height|size|gap|padding\w*|margin\w*|radius): *["'\d]/i);
  });
});

describe("states", () => {
  const withData = Object.values(UI_CATALOG).filter(({ states }) =>
    (states as readonly UiState[]).includes("stale"),
  );
  it.each(withData)(
    "$component: old data shows its time, missing data says so",
    ({ component }) => {
      expect(draw(samples[component]("ready", "neutral")).textContent).not.toContain("As of");
      expect(draw(samples[component]("stale", "neutral")).textContent).toContain("As of 08:00");
      expect(draw(samples[component]("missing", "neutral")).textContent).toContain("Not available");
    },
  );

  it("a list shows its rows, the words for none, and how many rows are left out", () => {
    expect(draw(samples.List("ready", "neutral")).textContent).toBe("Pay rentPack2 more");
    expect(draw(<List empty="Nothing to do." state="empty" />).textContent).toBe("Nothing to do.");
    expect(draw(<List empty="Nothing to do." state="empty" asOf="08:00" />).textContent).toBe(
      "Nothing to do.As of 08:00",
    );
  });

  it("C-15 text is text, whatever it holds", () => {
    const box = draw(<Text text={'<img src=x onerror="alert(1)"> [link](https://example.com)'} />);
    expect(box.querySelector("img, a, script")).toBeNull();
    expect(box.textContent).toContain("<img src=x");
  });
});

describe("screen readers", () => {
  it.each([
    ["Section", "[role=region], section", "Open tasks"],
    ["Card", "[role=group]", "Gym"],
    ["Stat", "[role=group]", "Open"],
    ["Progress", "[role=progressbar]", "Focus"],
    ["Button", "button, [role=button]", "Accept"],
  ] as const)("%s has a role and a name", (component, selector, name) => {
    const box = draw(samples[component]("ready", "neutral"));
    expect(find(box, selector).getAttribute("aria-label")).toBe(name);
  });

  it.each(["List", "Agenda"] as const)(
    "%s is a list of rows with the name of what holds it",
    (component) => {
      const box = draw(<Section title="Today">{samples[component]("ready", "neutral")}</Section>);
      const list = find(box, "[role=list], ul");
      expect(list.getAttribute("aria-label")).toBe("Today");
      expect(list.querySelectorAll("[role=listitem], li")).toHaveLength(2);
    },
  );

  it("titles are headings", () => {
    const heading = "h1, h2, h3, [role=heading]";
    expect(find(draw(samples.Section("ready", "neutral")), heading).textContent).toBe("Open tasks");
    expect(find(draw(samples.Card("ready", "neutral")), heading).textContent).toBe("Gym");
    expect(find(draw(<Text text="Now" variant="title" />), heading).textContent).toBe("Now");
  });

  it("a progress bar gives its numbers, and none when they are missing", () => {
    const bar = (state: UiState) =>
      find(draw(samples.Progress(state, "neutral")), "[role=progressbar]");
    expect(bar("ready").getAttribute("aria-valuenow")).toBe("45");
    expect(bar("ready").getAttribute("aria-valuemax")).toBe("120");
    expect(bar("ready").getAttribute("aria-valuetext")).toBe("45 / 120");
    expect(bar("missing").hasAttribute("aria-valuenow")).toBe(false);
    expect(bar("missing").getAttribute("aria-valuetext")).toBe("Not available");
  });
});

describe("Button", () => {
  const press = (state: UiState, act_: (button: HTMLElement) => void) => {
    const onPress = vi.fn();
    const button = find(
      draw(<Button label="Accept" state={state} onPress={onPress} />),
      "button, [role=button]",
    );
    act(() => act_(button));
    return { onPress, button };
  };
  const key = (name: string) => (button: HTMLElement) => {
    button.focus();
    for (const type of ["keydown", "keyup"]) {
      button.dispatchEvent(new KeyboardEvent(type, { key: name, bubbles: true, cancelable: true }));
    }
    // What a browser does for Enter and Space on a real <button>.
    if (button.tagName === "BUTTON") button.click();
  };

  it.each(["Enter", " "])("works with the key %j", (name) => {
    const { onPress, button } = press("ready", key(name));
    expect(onPress).toHaveBeenCalledTimes(1);
    expect(button.tabIndex).toBe(0);
  });

  it("works with a click, also after it failed", () => {
    expect(press("ready", (b) => b.click()).onPress).toHaveBeenCalledTimes(1);
    expect(press("failed", (b) => b.click()).onPress).toHaveBeenCalledTimes(1);
  });

  it.each(["busy", "disabled"] as const)("does nothing when it is %s, and says so", (state) => {
    const { onPress, button } = press(state, (b) => b.click());
    expect(onPress).not.toHaveBeenCalled();
    expect(button.getAttribute("aria-disabled")).toBe("true");
  });

  it("shows where the keyboard is", () => {
    const { button } = press("ready", (b) => b.focus());
    expect(styleOf(button, "outlineStyle")).toBe("solid");
  });
});
