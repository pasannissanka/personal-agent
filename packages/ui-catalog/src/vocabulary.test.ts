import { UiGap, UiTextVariant, UiTone } from "@hn/spec-schema";
import { space, themes, type } from "@hn/tokens";
import { describe, expect, it } from "vitest";

// Specs name intents and tokens hold the values, in two packages that cannot import each other.
describe("intents of the catalog", () => {
  it("every tone has a fill, and every tone but neutral a text colour", () => {
    for (const { color } of Object.values(themes)) {
      expect(Object.keys(color.fill)).toEqual(UiTone.options);
      expect(Object.keys(color.text)).toEqual(
        expect.arrayContaining(UiTone.options.filter((tone) => tone !== "neutral")),
      );
    }
  });

  it("every gap is a distance", () => {
    expect(Object.keys(space)).toEqual(UiGap.options);
  });

  it("every text variant is a type style", () => {
    expect(Object.keys(type.style)).toEqual(expect.arrayContaining(UiTextVariant.options));
  });
});
