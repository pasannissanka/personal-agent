import { describe, expect, it } from "vitest";
import { meetsThreshold, PACKAGE_NAME, SUITE_IDS } from "./index";

describe("@hn/evals", () => {
  it("exports its package name", () => {
    expect(PACKAGE_NAME).toBe("@hn/evals");
  });

  it("lists each suite once", () => {
    expect(new Set(SUITE_IDS).size).toBe(SUITE_IDS.length);
  });

  it("applies threshold operators", () => {
    expect(meetsThreshold({ op: ">=", value: 0.95 }, 0.95)).toBe(true);
    expect(meetsThreshold({ op: ">=", value: 0.95 }, 0.94)).toBe(false);
    expect(meetsThreshold({ op: "==", value: 0 }, 0)).toBe(true);
    expect(meetsThreshold({ op: "<=", value: 0.02 }, 0.03)).toBe(false);
  });
});
