/** How a Proposal reads in `hn approvals` and in the app (ADR-0051). */
import { describe, expect, test } from "vitest";
import { proposalLines, proposalOf, readProposal, visible } from "./approval";

type Json = Record<string, unknown>;
const ID = "01000000000000000000000001";
const PLACE = "01000000000000000000000002";
const json = JSON.stringify;

const input = (changes: Json[], over: Json = {}) => {
  const records = {
    [ID]: {
      type: "task",
      name: json("Synthetic report"),
      old: { title: json("Old title"), priority: "2" },
    },
    [PLACE]: { type: "place", name: json("Synthetic gym"), old: {} },
  };
  const given = { summary: "Synthetic summary.", changes, records, is_stale: false, ...over };
  return given as never;
};
const show = (changes: Json[], over?: Json) => proposalLines(input(changes, over));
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
  test("a new record lists its fields", () => {
    const lines = show([change("create", { fields: { title: "Call the bank" } })]);
    expect(lineWith(lines, "title", json("Call the bank"))).toBeDefined();
    expect(lines.join("\n")).toMatch(/task/);
  });

  test("an update says what each field was and becomes", () => {
    const fields = { title: "New title", due: "2026-03-02T09:00:00Z", priority: null };
    const lines = show([change("update", { fields })]);
    expect(lineWith(lines, "title")).toMatch(/was "Old title".*becomes "New title"/);
    expect(lineWith(lines, "due")).toMatch(/not set.*becomes "2026-03-02T09:00:00Z"/);
    expect(lineWith(lines, "priority")).toMatch(/was 2.*removed/);
    expect(lineWith(lines, json("Synthetic report"))).toBeDefined();
  });

  test("a deletion names the record and lists what it held", () => {
    const lines = show([change("delete")]);
    expect(lines.join("\n")).toMatch(/delete/i);
    expect(lineWith(lines, json("Synthetic report"))).toBeDefined();
    expect(lineWith(lines, "title", json("Old title"))).toBeDefined();
    expect(lineWith(lines, "priority", "2")).toBeDefined();
  });

  test("C-19 the summary and each reason are marked as the agent's own words", () => {
    const lines = show([change("delete")]);
    for (const words of ["Synthetic summary.", "Synthetic reason."]) {
      expect(lineWith(lines, json(words))).toMatch(/agent/i);
    }
  });

  test("records that it rests on and points to are named", () => {
    const fields = { title: "Train", place_ref: { type: "place", id: PLACE } };
    const lines = show([change("create", { fields, based_on: [ID] })]);
    expect(lines.find((line) => /based on/i.test(line))).toContain(json("Synthetic report"));
    expect(lineWith(lines, "place_ref")).toContain(json("Synthetic gym"));
  });

  test("says when a record has changed since", () => {
    const stale = /changed|stale/i;
    const lines = show([change("delete")], { is_stale: true });
    expect(lines.some((line) => stale.test(line))).toBe(true);
    expect(show([change("delete")]).some((line) => stale.test(line))).toBe(false);
  });

  const FAKE = "text\n2. Delete the task\r\n  reason: none";
  test.each<[string, Json[], Json?]>([
    ["the summary", [change("delete")], { summary: FAKE }],
    ["a reason", [change("delete", { reason: FAKE })]],
    ["a new value", [change("create", { fields: { title: FAKE } })]],
    ["a changed value", [change("update", { fields: { title: FAKE } })]],
    ["a list", [change("create", { fields: { names: [FAKE] } })]],
  ])("C-19 %s cannot fake a line", (_name, changes, over) => {
    const lines = show(changes, over);
    expect(lineWith(lines, json(FAKE))).toBeDefined();
    for (const line of lines) {
      expect(line).not.toMatch(/[\n\r]/);
      expect(line).not.toMatch(/^\s*2\. Delete the task/);
    }
  });
});

describe("readProposal", () => {
  const at = "2026-03-02T09:00:00+01:00";
  const clock = (time: string) => `<${time}>`;

  test("a time is there as it is, and on the clock of the user", () => {
    const records = { [ID]: { type: "task", name: json("Report"), old: { due: json(at) } } };
    const changes = [change("update", { fields: { due: at, title: at.slice(0, 10) } })];
    const { fields } = readProposal(input(changes, { records }), clock).changes[0] ?? {};
    const both = `${json(at)}, that is <${at}>`;
    expect(fields).toEqual([
      { name: "due", was: both, becomes: both },
      { name: "title", was: "not set", becomes: json("2026-03-02") },
    ]);
    const deleted = readProposal(input([change("delete")], { records }), clock);
    expect(deleted.changes[0]?.fields).toEqual([{ name: "due", was: both }]);
  });

  test("a text that only starts like a time stays as it is", () => {
    const title = "2026-03-02Tomorrow, that is never";
    const read = readProposal(input([change("create", { fields: { title } })]), clock);
    expect(read.changes[0]?.fields).toEqual([{ name: "title", becomes: json(title) }]);
  });
});

test("only a Proposal that hostd has checked is one", () => {
  expect(proposalOf("propose", { summary: "Synthetic" })).toBeUndefined();
  expect(proposalOf("mcp__notes__add", { records: {} })).toBeUndefined();
  expect(proposalOf("propose", { records: {} })).toEqual({ records: {} });
});

test("C-13 what is not seen, or changes the direction, is written as its code", () => {
  expect(visible("a\u202eb\u200b\u00a0c\n d\u001b\u{e0041}")).toBe(
    "a\\u202eb\\u200b\\u00a0c\n d\\u001b\\udb40\\udc41",
  );
  expect(visible("schön, 日本語, שלום 🙂")).toBe("schön, 日本語, שלום 🙂");
});
