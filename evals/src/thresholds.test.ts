import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseThresholds } from "./thresholds";

const real = () =>
  JSON.parse(readFileSync(new URL("../thresholds.json", import.meta.url), "utf8")) as unknown;

const entry = {
  id: "t-1",
  suite: "routing",
  metric: "m",
  op: ">=",
  value: 1,
  gates: ["pr"],
  source: "plan",
};
const budget = {
  liveRunCapUsdEnv: "EVAL_BUDGET_USD",
  liveRunCapUsdDefault: 6,
  onExhausted: "incomplete",
  source: "proposed",
};
const file = (thresholds: unknown, patch: object = {}) => ({
  budget: { ...budget, ...patch },
  thresholds,
});

describe("parseThresholds", () => {
  it("accepts the repository's thresholds.json", () => {
    const parsed = parseThresholds(real());
    expect(parsed.usualBudgetUsd).toBe(6);
    expect(parsed.thresholds.map((t) => t.id)).toContain("pa-invented-ids");
  });

  it.each<[string, Record<string, unknown>, string]>([
    ["missing id", { id: undefined }, "id"],
    ["duplicate id", { id: "t-0" }, "id"],
    ["unknown suite", { suite: "nope" }, "suite"],
    ["unknown op", { op: ">" }, "op"],
    ["unknown gate", { gates: ["merge"] }, "gates"],
    ["empty gates", { gates: [] }, "gates"],
    ["unknown source", { source: "guess" }, "source"],
    ["string value", { value: "1" }, "value"],
    ["NaN value", { value: Number.NaN }, "value"],
    ["infinite value", { value: Number.POSITIVE_INFINITY }, "value"],
    ["empty metric", { metric: "" }, "metric"],
    ["non-string note", { note: 1 }, "note"],
    ["unknown field", { treshold: 1 }, "treshold"],
  ])("names the entry and the field for a %s", (_name, patch, field) => {
    const value = file([
      { ...entry, id: "t-0" },
      { ...entry, ...patch },
    ]);
    expect(() => parseThresholds(value)).toThrow(new RegExp(`\\b${field}\\b`));
    // Either the id of the second entry or its index (1).
    expect(() => parseThresholds(value)).toThrow(/t-[01]\b|\b1\b/);
  });

  it.each<[string, unknown, RegExp]>([
    ["a non-object file", null, /threshold|object/i],
    ["thresholds that are no array", file({}), /thresholds/],
    ["no thresholds", file([]), /thresholds/],
    ["another env name", file([entry], { liveRunCapUsdEnv: "X" }), /liveRunCapUsdEnv/],
    ["another onExhausted", file([entry], { onExhausted: "pass" }), /onExhausted/],
    ["a zero default", file([entry], { liveRunCapUsdDefault: 0 }), /liveRunCapUsdDefault/],
    ["a string default", file([entry], { liveRunCapUsdDefault: "6" }), /liveRunCapUsdDefault/],
  ])("rejects %s", (_name, value, message) => {
    expect(() => parseThresholds(value)).toThrow(message);
  });
});
