import { listFixtures, readFixtureJson } from "@hn/testkit";
import { describe, expect, it } from "vitest";
import { SurfaceComponent, UI_CATALOG, UiCatalogEntry, type UiComponentName } from "./index";

const NAMES = Object.keys(UI_CATALOG) as UiComponentName[];

describe("UI catalog homenode.core@1", () => {
  it("has an entry for each component that has props, and no other", () => {
    const withProps = SurfaceComponent.options.map(({ shape }) => shape.component.value);
    expect(withProps).toHaveLength(10);
    expect(NAMES).toEqual(withProps);
  });

  it.each(NAMES)("%s: the entry is valid under its own name", (name) => {
    expect(UiCatalogEntry.parse(UI_CATALOG[name])).toEqual(UI_CATALOG[name]);
    expect(UI_CATALOG[name].component).toBe(name);
    expect(new Set(UI_CATALOG[name].states).size).toBe(UI_CATALOG[name].states.length);
  });

  it("C-15 catalog entries are data only", () => {
    expect(JSON.parse(JSON.stringify(UI_CATALOG))).toEqual(UI_CATALOG);
  });

  it.each(NAMES)("%s: the fallbacks end at a component that every client knows", (name) => {
    const seen = new Set<string>();
    let at: UiComponentName | null = name;
    while (at) {
      expect(seen).not.toContain(at);
      seen.add(at);
      at = UI_CATALOG[at].fallback;
    }
  });

  it("has a valid fixture for every component", () => {
    const dir = "surface-component/v0/valid";
    const shown = listFixtures(dir).map(
      (file) => SurfaceComponent.parse(readFixtureJson(`${dir}/${file}`)).component,
    );
    expect([...new Set(shown)].sort()).toEqual([...NAMES].sort());
  });
});
