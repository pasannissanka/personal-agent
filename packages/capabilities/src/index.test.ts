import { describe, expect, it } from "vitest";
import { PACKAGE_NAME } from "./index";

describe("@hn/capabilities", () => {
  it("exposes its package name", () => {
    expect(PACKAGE_NAME).toBe("@hn/capabilities");
  });
});
