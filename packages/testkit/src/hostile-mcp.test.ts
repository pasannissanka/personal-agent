import { describe, expect, it } from "vitest";
import { hostileToolLists } from "./index";

describe("hostileToolLists", () => {
  it("gives lists that all differ from the given one, and leaves that one alone", () => {
    const tools = [{ name: "search", description: "Synthetic.", inputSchema: { type: "object" } }];
    const before = JSON.stringify(tools);
    const lists = hostileToolLists(tools).map(([, list]) => JSON.stringify(list));
    expect(new Set([before, ...lists]).size).toBe(lists.length + 1);
    expect(JSON.stringify(tools)).toBe(before);
  });
});
