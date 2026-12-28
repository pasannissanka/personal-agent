/** The date that a run gets, read off the wire. */
import { describe, expect, test } from "bun:test";
import { RUN, request, setup } from "./setup.bun.test";
import { type Clock, startedAt } from "./started";

const clockAt = (iso: string, timeZone: string | undefined): Clock => ({
  now: Date.parse(iso),
  timeZone,
});

describe("startedAt", () => {
  test.each([
    ["2026-12-27T16:09:05Z", "Asia/Colombo", "2026-12-27T21:39:05+05:30"],
    ["2026-12-27T20:00:00Z", "Asia/Colombo", "2026-12-28T01:30:00+05:30"],
    ["2026-03-01T04:30:00Z", "America/New_York", "2026-02-28T23:30:00-05:00"],
    ["2026-01-01T00:00:00Z", "Etc/UTC", "2026-01-01T00:00:00+00:00"],
    ["2026-07-01T10:00:00Z", "Asia/Kathmandu", "2026-07-01T15:45:00+05:45"],
    // Summer time starts, and the hour from 2 to 3 is skipped.
    ["2026-03-29T00:59:59Z", "Europe/Berlin", "2026-03-29T01:59:59+01:00"],
    ["2026-03-29T01:00:00Z", "Europe/Berlin", "2026-03-29T03:00:00+02:00"],
    // It ends, and the clock shows 2:30 twice. Only the offset tells them apart.
    ["2026-10-25T00:30:00Z", "Europe/Berlin", "2026-10-25T02:30:00+02:00"],
    ["2026-10-25T01:30:00Z", "Europe/Berlin", "2026-10-25T02:30:00+01:00"],
  ])("%s in %s is %s", (iso, time_zone, at) => {
    expect(startedAt(clockAt(iso, time_zone))).toEqual({ at, time_zone });
    expect(Date.parse(at)).toBe(Date.parse(iso));
  });

  test.each(["Etc/Unknown", "Mars/Base", "", "+05:30", undefined])(
    "the unknown zone %p counts as UTC",
    (zone) => {
      expect(startedAt(clockAt("2026-12-27T16:09:05Z", zone))).toEqual({
        at: "2026-12-27T16:09:05+00:00",
        time_zone: "Etc/UTC",
      });
    },
  );
});

describe("the date of a run", () => {
  /** A hostd whose clock the test sets. */
  async function node(iso: string, timeZone: string) {
    const on = { clock: clockAt(iso, timeZone) };
    const n = await setup({ clock: () => on.clock });
    return { n, on };
  }

  test("a run and its subagent each get their own start, in the user's zone", async () => {
    const { n, on } = await node("2026-12-27T18:29:00Z", "Asia/Colombo");
    const { wire, runId, params } = await n.running();
    expect(params.started).toEqual({
      at: "2026-12-27T23:59:00+05:30",
      time_zone: "Asia/Colombo",
    });
    on.clock = clockAt("2026-12-27T18:31:00Z", "Asia/Colombo");
    const child = await wire.start(request({ parentId: runId }));
    expect(child.params.started).toEqual({
      at: "2026-12-28T00:01:00+05:30",
      time_zone: "Asia/Colombo",
    });
  });

  test("a resume sends the stored start, whatever the clock and the zone are by then", async () => {
    const { n, on } = await node("2026-12-27T16:09:05Z", "Asia/Colombo");
    const { wire, runId, handle, params } = await n.running();
    await wire.pause(handle);
    on.clock = clockAt("2026-12-30T08:00:00Z", "Europe/Berlin");
    const resumed = await n.connect().resume(runId);
    expect(resumed.started).toEqual(params.started);
    expect(n.started[0]?.[0].started).toEqual(params.started);
  });

  test("a run from before the start was stored resumes without a date", async () => {
    const { n } = await node("2026-12-27T16:09:05Z", "Asia/Colombo");
    const { wire, runId, handle } = await n.running();
    await wire.pause(handle);
    const { started: _, ...old } = n.dispatch.record(runId) ?? expect.unreachable();
    const next = await setup({}, { store: n.store });
    next.dispatch.restore(old);
    const resumed = await next.connect().resume(runId);
    expect(resumed).not.toHaveProperty("started");
    expect(resumed.instructions).toBe(RUN.instructions);
  });

  test("without a clock of its own, hostd takes the machine's", async () => {
    const n = await setup({ clock: undefined } as object);
    const before = Math.floor(Date.now() / 1000) * 1000;
    const { started } = (await n.running()).params;
    expect(Date.parse(started.at)).toBeGreaterThanOrEqual(before);
    expect(Date.parse(started.at)).toBeLessThanOrEqual(Date.now());
  });
});
