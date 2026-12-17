import { describe, expect, it } from "vitest";
import { PACKAGE_NAME } from "./index";

describe("@hn/client-store", () => {
  it("exposes its package name", () => {
    expect(PACKAGE_NAME).toBe("@hn/client-store");
  });
});
