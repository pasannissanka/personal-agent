import { describe, expect, it } from "vitest";
import { PACKAGE_NAME } from "./index";

describe("@hn/spec-renderer", () => {
  it("exposes its package name", () => {
    expect(PACKAGE_NAME).toBe("@hn/spec-renderer");
  });
});
