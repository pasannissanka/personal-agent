import { describe, expect, it } from "vitest";
import { limitItems, programPath } from "./windows";

describe("C-08 the limits that hn-jail gets on Windows", () => {
  const limits = { memMb: 512, pids: 8, cpus: 1 };
  it.each([
    [1, "cpu-rate:10000"],
    [3, "cpu-rate:3333"],
    [64, "cpu-rate:156"],
    [20_000, "cpu-rate:1"],
  ])("one processor of %d is never rounded up", (processors, rate) => {
    expect(limitItems(limits, processors)).toEqual(["memory:536870912", "processes:8", rate]);
  });
  it("is at most the whole machine", () => {
    expect(limitItems({ ...limits, cpus: 4 }, 2)).toContain("cpu-rate:10000");
  });
});

it("a program has its extension in its name on Windows only", () => {
  expect(programPath("C:\\hn\\agentd", true)).toBe("C:\\hn\\agentd.exe");
  expect(programPath("C:\\hn\\agentd.EXE", true)).toBe("C:\\hn\\agentd.EXE");
  expect(programPath("/opt/hn/agentd", false)).toBe("/opt/hn/agentd");
});
