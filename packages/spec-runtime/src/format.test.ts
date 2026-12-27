import type { UiFormat } from "@hn/spec-schema";
import { describe, expect, it } from "vitest";
import { formatValue, readText } from "./index";

const GB = { locale: "en-GB", timeZone: "Asia/Colombo" };
const US = { locale: "en-US", timeZone: "America/New_York" };
const DE = { locale: "de-DE", timeZone: "Europe/Berlin" };
const FR = { locale: "fr-FR", timeZone: "Europe/Paris" };
const at = "2026-03-01T22:05:00Z";
/** Texts are written here with plain spaces. */
const show = (...args: Parameters<typeof formatValue>) =>
  formatValue(...args)?.replaceAll("\u00a0", " ");

describe("formatValue", () => {
  it.each([
    ["date", at, GB, "02/03/2026"],
    ["date", at, US, "03/01/2026"],
    ["date", at, DE, "01.03.2026"],
    ["time", at, GB, "03:35"],
    ["time", at, US, "05:05 PM"],
    ["time", "2026-03-01T22:05:00+05:30", DE, "17:35"],
    ["duration", 85, GB, "1 h 25 min"],
    ["duration", 120, GB, "2 h"],
    ["duration", 0, GB, "0 min"],
    ["duration", 59.6, GB, "1 h"],
    ["duration", -30, GB, "-30 min"],
    ["duration", 90_000, DE, "1.500 h"],
    ["number", 1234567.891, GB, "1,234,567.89"],
    ["number", 1234567.891, DE, "1.234.567,89"],
    ["number", 1234567, FR, "1 234 567"],
    [undefined, 1500, GB, "1,500"],
    [undefined, "2 for 1", GB, "2 for 1"],
  ] as [UiFormat | undefined, unknown, typeof GB, string][])(
    "%s of %j",
    (format, value, region, text) => {
      expect(show(value, format, region)).toBe(text);
    },
  );

  it.each([
    ["1500", "LKR", GB, "LKR 1,500.00"],
    ["1500.5", "EUR", DE, "1.500,50 EUR"],
    ["1500", "JPY", GB, "JPY 1,500"],
    ["0.125", "USD", US, "USD 0.125"],
    ["12345678901234567890.12", "USD", US, "USD 12,345,678,901,234,567,890.12"],
  ])("money: %s %s", (amount, currency, region, text) => {
    expect(show(amount, "money", region, currency)).toBe(text);
  });

  it("uses one kind of space, whatever the engine writes", () => {
    for (const text of [
      formatValue(at, "time", US),
      formatValue(1234567, "number", FR),
      formatValue("1500", "money", GB, "LKR"),
      formatValue(85, "duration", GB),
    ]) {
      expect(text).toMatch(/\u00a0/);
      expect(text?.replaceAll("\u00a0", "")).not.toMatch(/\s/);
    }
  });

  it.each([
    ["date", "3 March"],
    ["date", "2026-02-30T10:00:00Z"],
    ["time", 1_772_000_000_000],
    ["duration", "85"],
    ["number", "12"],
    ["number", Number.NaN],
    ["money", 12],
    ["money", "1e3"],
    [undefined, true],
    [undefined, { title: "x" }],
    [undefined, ["x"]],
  ] as [UiFormat | undefined, unknown][])("%s refuses %j", (format, value) => {
    expect(formatValue(value, format, GB, "LKR")).toBeUndefined();
  });

  it("gives nothing for a time zone, locale or currency that is not one", () => {
    expect(formatValue(at, "time", { ...GB, timeZone: "Mars/Base" })).toBeUndefined();
    expect(formatValue(at, "time", { ...GB, locale: "not a locale" })).toBeUndefined();
    for (const currency of [undefined, null, 1, "usd", "$"]) {
      expect(formatValue("12", "money", GB, currency)).toBeUndefined();
    }
  });
});

describe("readText", () => {
  const spend = {
    data: { amount: "12.50", currency: "EUR", title: "Books" },
    dataClass: "local_only",
  } as const;

  it("takes the currency from beside the amount", () => {
    const text = { state: "ready", value: "EUR\u00a012.50", dataClass: "local_only" };
    expect(
      readText({ queries: { spend } }, { path: "/spend/amount", format: "money" }, GB),
    ).toEqual(text);
    expect(readText({ row: spend }, { path: "/amount", format: "money" }, GB)).toEqual(text);
  });

  it("never takes it from another query", () => {
    const queries = {
      amount: { data: "12.50", dataClass: "shareable" },
      currency: { data: "EUR", dataClass: "shareable" },
    } as const;
    expect(readText({ queries }, { path: "/amount", format: "money" }, GB)).toEqual({
      state: "missing",
    });
  });

  it("is missing when the value does not fit the format, and keeps the age when it does", () => {
    expect(readText({ row: spend }, { path: "/title", format: "date" }, GB)).toEqual({
      state: "missing",
    });
    expect(readText({ row: spend }, { path: "/gone" }, GB)).toEqual({ state: "missing" });
    expect(readText({ row: { ...spend, staleSince: at } }, { path: "/title" }, GB)).toEqual({
      state: "stale",
      value: "Books",
      dataClass: "local_only",
      staleSince: at,
    });
  });
});
