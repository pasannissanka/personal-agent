import { describe, expect, it } from "vitest";
import { type ColorTokens, type Hex, THEME_NAMES, themes } from "./index";

// WCAG 2.2: 1.4.3 for text at any size, 1.4.11 for the parts of a control.
const AA_TEXT = 4.5;
const AA_CONTROL = 3;

function luminance(hex: Hex): number {
  if (!/^#[0-9a-f]{6}$/.test(hex)) throw new Error(`not a six-digit colour: ${hex}`);
  const [r = 0, g = 0, b = 0] = [1, 3, 5].map((at) => {
    const c = Number.parseInt(hex.slice(at, at + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: Hex, b: Hex): number {
  const [x, y] = [luminance(a), luminance(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

type Pair = { name: string; front: Hex; back: Hex };

function onSurfaces(color: ColorTokens, group: string, fronts: Record<string, Hex>): Pair[] {
  return Object.entries(fronts).flatMap(([front, hex]) =>
    Object.entries(color.surface).map(([surface, back]) => ({
      name: `${group}.${front} on surface.${surface}`,
      front: hex,
      back,
    })),
  );
}

function failures(pairs: Pair[], minimum: number): string[] {
  return pairs
    .filter(({ front, back }) => contrast(front, back) < minimum)
    .map(({ name, front, back }) => `${name}: ${contrast(front, back).toFixed(2)}`);
}

describe("contrast", () => {
  it("measures as WCAG does", () => {
    expect(contrast("#000000", "#ffffff")).toBeCloseTo(21, 5);
    expect(contrast("#777777", "#ffffff")).toBeCloseTo(4.48, 2);
    expect(failures([{ name: "grey", front: "#777777", back: "#ffffff" }], AA_TEXT)).toEqual([
      "grey: 4.48",
    ]);
  });

  it.each(THEME_NAMES)("every text and background pair is AA in the %s theme", (name) => {
    const { color } = themes[name];
    const fills = Object.entries(color.fill).map(([fill, back]) => ({
      name: `onFill.${fill}`,
      front: color.onFill[fill as keyof ColorTokens["onFill"]],
      back,
    }));
    const pairs = [...onSurfaces(color, "text", color.text), ...fills];
    expect(pairs).toHaveLength(6 * 3 + 5);
    expect(failures(pairs, AA_TEXT)).toEqual([]);
  });

  it.each(THEME_NAMES)("control outlines and focus rings can be seen in the %s theme", (name) => {
    const { color } = themes[name];
    const { control, focus } = color.line;
    expect(failures(onSurfaces(color, "line", { control, focus }), AA_CONTROL)).toEqual([]);
  });
});
