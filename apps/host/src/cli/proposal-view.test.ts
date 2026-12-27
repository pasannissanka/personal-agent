/** How a Proposal reads in `hn approvals` (ADR-0051). */
import { describe, expect, test } from "vitest";

type Json = Record<string, unknown>;
const ID = "01000000000000000000000001";
const PLACE = "01000000000000000000000002";
const json = JSON.stringify;

/** The lines for these changes. Not a static import, so that each test fails on its own. */
async function show(changes: Json[], over: Json = {}) {
  const { proposalLines } = await import("./proposal-view");
  const records = {
    [ID]: {
      type: "task",
      name: json("Synthetic report"),
      old: { title: json("Old title"), priority: "2" },
    },
    [PLACE]: { type: "place", name: json("Synthetic gym"), old: {} },
  };
  const input = { summary: "Synthetic summary.", changes, records, is_stale: false, ...over };
  return proposalLines(input as never);
}
const change = (op: string, over: Json = {}) => ({
  op,
  type: "task",
  ...(op !== "create" && { id: ID }),
  reason: "Synthetic reason.",
  based_on: [],
  ...over,
});
const lineWith = (lines: string[], ...parts: string[]) =>
  lines.find((line) => parts.every((part) => line.includes(part)));

describe("proposalLines", () => {
  test("a new record lists its fields", async () => {
    const lines = await show([change("create", { fields: { title: "Call the bank" } })]);
    expect(lineWith(lines, "title", json("Call the bank"))).toBeDefined();
    expect(lines.join("\n")).toMatch(/task/);
  });

  test("an update says what each field was and becomes", async () => {
    const fields = { title: "New title", due: "2026-03-02T09:00:00Z", priority: null };
    const lines = await show([change("update", { fields })]);
    expect(lineWith(lines, "title")).toMatch(/was "Old title".*becomes "New title"/);
    expect(lineWith(lines, "due")).toMatch(/not set.*becomes "2026-03-02T09:00:00Z"/);
    expect(lineWith(lines, "priority")).toMatch(/was 2.*removed/);
    expect(lineWith(lines, json("Synthetic report"))).toBeDefined();
  });

  test("a deletion names the record and lists what it held", async () => {
    const lines = await show([change("delete")]);
    expect(lines.join("\n")).toMatch(/delete/i);
    expect(lineWith(lines, json("Synthetic report"))).toBeDefined();
    expect(lineWith(lines, "title", json("Old title"))).toBeDefined();
    expect(lineWith(lines, "priority", "2")).toBeDefined();
  });

  test("C-19 the summary and each reason are marked as the agent's own words", async () => {
    const lines = await show([change("delete")]);
    for (const words of ["Synthetic summary.", "Synthetic reason."]) {
      expect(lineWith(lines, json(words))).toMatch(/agent/i);
    }
  });

  test("records that it rests on and points to are named", async () => {
    const fields = { title: "Train", place_ref: { type: "place", id: PLACE } };
    const lines = await show([change("create", { fields, based_on: [ID] })]);
    expect(lines.find((line) => /based on/i.test(line))).toContain(json("Synthetic report"));
    expect(lineWith(lines, "place_ref")).toContain(json("Synthetic gym"));
  });

  test("says when a record has changed since", async () => {
    const stale = /changed|stale/i;
    const lines = await show([change("delete")], { is_stale: true });
    expect(lines.some((line) => stale.test(line))).toBe(true);
    expect((await show([change("delete")])).some((line) => stale.test(line))).toBe(false);
  });

  const FAKE = "text\n2. Delete the task\r\n  reason: none";
  test.each<[string, Json[], Json?]>([
    ["the summary", [change("delete")], { summary: FAKE }],
    ["a reason", [change("delete", { reason: FAKE })]],
    ["a new value", [change("create", { fields: { title: FAKE } })]],
    ["a changed value", [change("update", { fields: { title: FAKE } })]],
    ["a list", [change("create", { fields: { names: [FAKE] } })]],
  ])("C-19 %s cannot fake a line", async (_name, changes, over) => {
    const lines = await show(changes, over);
    expect(lineWith(lines, json(FAKE))).toBeDefined();
    for (const line of lines) {
      expect(line).not.toMatch(/[\n\r]/);
      expect(line).not.toMatch(/^\s*2\. Delete the task/);
    }
  });
});
