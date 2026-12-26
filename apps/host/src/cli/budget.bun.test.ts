/** How the budget reads in `hn status`. That its numbers are those of the gateway is in egress/limits.bun.test.ts. */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { budgetLines } from "./budget";

const zone = process.env.TZ;
beforeAll(() => {
  process.env.TZ = "Asia/Kolkata";
});
afterAll(() => {
  process.env.TZ = zone ?? "Etc/UTC";
});

const WEEK_END = "2026-03-15T18:30:00.000Z";
const WINDOW_END = "2026-03-10T20:00:00.000Z";
const week = (spent_usd = 0, limit_usd: number | null = 20) => ({
  limit_usd,
  spent_usd,
  resets_at: WEEK_END,
});
const window = (
  spent_usd = 0,
  limit_usd: number | null = 5,
  resets_at: string | null = WINDOW_END,
) => ({ limit_usd, spent_usd, resets_at });

test("says what is spent, what is left and when each resets, in the time zone of the user", () => {
  const lines = budgetLines({ window: window(1.1), week: week(7.25) });
  expect(lines).toEqual([
    "budget for paid models:",
    expect.stringMatching(
      /^ {2}8-hour window: \$1\.10 spent, \$3\.90 left of \$5\.00, resets Wed,? 11 Mar,? 01:30 (IST|GMT\+5:30)$/,
    ),
    expect.stringMatching(
      /^ {2}week: \$7\.25 spent, \$12\.75 left of \$20\.00, resets Mon,? 16 Mar,? 00:00 (IST|GMT\+5:30)$/,
    ),
  ]);
});

test("says that no window is open, and what the next one has", () => {
  const lines = budgetLines({ window: window(0, 5, null), week: week(3) });
  expect(lines[1]).toBe("  8-hour window: none is open; the next paid call opens one with $5.00");
  // Not when the week is spent: the gateway refuses that call.
  const over = budgetLines({ window: window(0, 5, null), week: week(20) });
  expect(over[1]).toBe("  8-hour window: none is open");
});

test.each([
  ["the limit", 5, "$5.00 spent, nothing left of $5.00"],
  ["more than the limit", 5.2, "$5.20 spent, nothing left of $5.00"],
  ["a little less than the limit", 4.999, "$5.00 spent, less than $0.01 left of $5.00"],
  ["a part of a cent", 0.0002, "$0.01 spent, $4.99 left of $5.00"],
])("%s: never shows more than there is", (_, spent, expected) => {
  expect(budgetLines({ window: window(spent), week: week(spent) })[1]).toContain(expected);
});

test("a budget below a cent is shown as it was set", () => {
  const [, line] = budgetLines({ window: window(0.001, 0.005), week: week(0.001) });
  expect(line).toContain("$0.01 spent, less than $0.01 left of $0.005");
});

test.each([
  ["none", null, null, "8 hours and the week"],
  ["a budget of 0", 0, 0, "8 hours and the week"],
  ["none for the window", null, 20, "8 hours"],
  ["none for the week", 5, null, "the week"],
])("%s: says that paid calls are off", (_, ofWindow, ofWeek, which) => {
  const off = `budget: none is set for ${which}, so paid calls are off`;
  const closed = window(0, ofWindow, null);
  expect(budgetLines({ window: closed, week: week(0, ofWeek) })).toEqual([off]);
  // What was spent before still shows.
  const lines = budgetLines({ window: closed, week: week(2, ofWeek) });
  expect([lines.length, lines[0]]).toEqual([3, off]);
  expect(lines[2]).toContain("$2.00 spent");
});

test("an older hostd does not tell", () => {
  expect(budgetLines(undefined)).toEqual(["budget: hostd does not tell"]);
});
