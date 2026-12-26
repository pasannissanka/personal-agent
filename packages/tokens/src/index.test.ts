import { describe, expect, it } from "vitest";
import { PACKAGE_NAME, space, themes, type } from "./index";

describe("@hn/tokens", () => {
  it("exposes its package name", () => {
    expect(PACKAGE_NAME).toBe("@hn/tokens");
  });

  it("changes only colour between the themes", () => {
    expect(themes.light.color).not.toEqual(themes.dark.color);
    for (const theme of Object.values(themes)) {
      expect(theme.type).toBe(type);
      expect(theme.space).toBe(space);
    }
  });

  it("keeps text and gaps on the 4-pixel grid, with room between lines", () => {
    for (const { size, line } of Object.values(type.style)) {
      expect(line % 4).toBe(0);
      expect(line).toBeGreaterThan(size);
    }
    const gaps = Object.values(space);
    expect(gaps.every((gap) => gap % 4 === 0)).toBe(true);
    expect(gaps).toEqual([...gaps].sort((a, b) => a - b));
  });
});
