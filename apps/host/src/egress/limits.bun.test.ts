/** The limits of an 8-hour window and of a week: what all runs cost together, held in the audit log (C-10, ADR-0047). */
import { afterAll, afterEach, beforeAll, describe, expect, it } from "bun:test";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { redact } from "@hn/log";
import type { Store } from "../store/index";
import {
  type Ask,
  activeRouting,
  ask,
  routingFile,
  statusOf,
  tempStore,
  undoAll,
} from "./__fixtures__/gateway";
import { Egress, EgressError } from "./index";

// Bun tests run in UTC, where a UTC day would pass for a local one. This zone also has days of 23 and 25 hours.
const zone = process.env.TZ;
beforeAll(() => {
  process.env.TZ = "Europe/Berlin";
});
afterAll(() => {
  process.env.TZ = zone ?? "Etc/UTC";
});
afterEach(undoAll);

interface Setup {
  store?: Store;
  routing?: unknown;
  clock?: { now: number };
  reply?: () => Response | Promise<Response>;
  llamaServerPort?: number;
}

/** A dollar for a million tokens on the small tier and a budget of 5, as in the fixture. */
async function gateway({ routing, reply, llamaServerPort, ...over }: Setup = {}) {
  const store = over.store ?? (await tempStore());
  const clock = over.clock ?? { now: new Date(2026, 2, 10, 12).getTime() };
  const begun: boolean[] = [];
  const charges: number[] = [];
  const faults: unknown[] = [];
  const dialled: number[] = [];
  /** What the next answer says it cost, in USD. */
  const next = { usd: 0 };
  const usage = () => ({ prompt_tokens: next.usd * 1e6, completion_tokens: 0 });
  const egress = new Egress({
    store,
    routingFile: routingFile(routing),
    providers: new Map([["example-cloud", { url: "https://api.example.com/v1" }]]),
    mcpServers: new Map([["notes", { url: "https://mcp.example.com/rpc" }]]),
    ...(llamaServerPort !== undefined && { llamaServerPort }),
    secret: () => redact("synthetic-key"),
    now: () => clock.now,
    onFault: (error) => faults.push(error),
    dialRemote: async (out) => {
      dialled.push(out.body?.length ?? 0);
      return reply ? reply() : Response.json({ usage: usage() });
    },
  });
  const call = (over: Ask = {}) => ask(egress, { begun, charges, ...over });
  const spend = async (usd: number, over: Ask = {}) => {
    next.usd = usd;
    return statusOf(call(over));
  };
  const rows = () => store.all("SELECT * FROM egress_log ORDER BY seq");
  return { egress, store, clock, begun, charges, faults, dialled, next, call, spend, rows };
}

const priced = (
  small: { input: number; output: number },
  maxBudget: number | null | undefined = 5,
  maxWeeklyBudget: number | null | undefined = 1000,
) => {
  const file = activeRouting();
  file.tiers.small.pricePerMtokUsd = small;
  return { ...file, maxBudget, maxWeeklyBudget };
};

async function llama() {
  const server = createServer((_, res) => res.end('{"ok":1}'));
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return { port: (server.address() as AddressInfo).port, stop: () => server.close() };
}

describe("what the audit log says a request cost", () => {
  const PRICES = { input: 3, output: 7 };
  const USAGE = { prompt_tokens: 1000, completion_tokens: 500 };

  it("C-10 is reserved before the request goes out, and replaced by the final cost", async () => {
    let before: unknown;
    const node = await gateway({
      routing: priced(PRICES),
      reply: () => {
        before = node.rows()[0]?.cost;
        return Response.json({ usage: USAGE });
      },
    });
    expect(await statusOf(node.call())).toBe(200);
    expect(before).toBeCloseTo(((node.dialled[0] ?? 0) * 3) / 1e6, 12);
    expect(node.rows()[0]?.cost).toBeCloseTo(0.0065, 12);
    expect(node.charges).toEqual([node.rows()[0]?.cost as number]);
  });

  const gone = (code: "egress.unreachable" | "egress.address_refused") => () =>
    Promise.reject(new EgressError(code, "synthetic"));
  it.each<[string, () => Response | Promise<Response>, (bytes: number) => number]>([
    ["is discarded", () => new Response("no", { status: 429 }), () => 0],
    ["is refused", gone("egress.address_refused"), () => 0],
    ["gets no answer", gone("egress.unreachable"), (bytes) => (bytes * 3) / 1e6],
    ["has no count", () => new Response("abcd"), (bytes) => (bytes * 3 + 4 * 7) / 1e6],
  ])("C-10 is what the run is charged when the request %s", async (_, reply, expected) => {
    const node = await gateway({ routing: priced(PRICES), reply });
    await statusOf(node.call());
    expect(node.rows()[0]?.cost).toBeCloseTo(expected(node.dialled[0] ?? 0), 12);
    expect(node.charges).toEqual([node.rows()[0]?.cost as number]);
  });

  it("is zero for a free request and NULL for an MCP one", async () => {
    const local = await llama();
    const node = await gateway({ llamaServerPort: local.port });
    expect(await statusOf(node.call({ as: "local" }))).toBe(200);
    const mcp = new Request("http://host.test/mcp/notes", { method: "POST", body: "{}" });
    expect(await statusOf(node.egress.mcp(mcp, "run-mcp"))).toBe(200);
    expect(node.rows().map((row) => row.cost)).toEqual([0, null]);
    local.stop();
  });

  it("has a column and an index for each sum", async () => {
    const store = await tempStore();
    const columns = store.all(
      "SELECT * FROM pragma_table_info('egress_log') WHERE name IN ('cost', 'window_start')",
    );
    expect(columns).toMatchObject([
      { name: "cost", type: "REAL", notnull: 0 },
      { name: "window_start", type: "INTEGER", notnull: 0 },
    ]);
    const indexed = store.all(
      "SELECT c.name FROM pragma_index_list('egress_log') i, pragma_index_info(i.name) c",
    );
    expect(indexed.map((c) => c.name).sort()).toEqual(["at", "window_start"]);
  });
});

const HOUR = 3_600_000;
const RATE = { input: 1, output: 1 };
/** The code of a refusal, or the status of an answer. */
const outcomeOf = async (response: Promise<Response>) => {
  const got = await response;
  const body = (await got.json()) as { error: { code: string } };
  return got.status === 402 ? body.error.code : got.status;
};

describe("the limit of a window", () => {
  it("C-10 refuses a paid call once all runs of the window have cost maxBudget", async () => {
    const local = await llama();
    const node = await gateway({ llamaServerPort: local.port });
    expect(await node.spend(2.5, { run: "run-a" })).toBe(200);
    expect(await node.spend(2.5, { run: "run-b" })).toBe(200);
    const refused = await node.call({ run: "run-c" });
    expect(refused.status).toBe(402);
    expect(await refused.json()).toEqual({
      error: { message: expect.any(String), code: "egress.window_limit" },
    });
    expect(await outcomeOf(node.call({ as: "large" }))).toBe("egress.window_limit");
    expect([node.dialled.length, node.rows().length, node.begun.length]).toEqual([2, 2, 2]);
    expect(await statusOf(node.call({ as: "local" }))).toBe(200);
    local.stop();
  });

  it("C-10 lasts 8 hours from its first paid call, also over midnight", async () => {
    const start = new Date(2026, 2, 10, 20).getTime();
    const node = await gateway({ clock: { now: start } });
    expect(await node.spend(2.5)).toBe(200);
    node.clock.now = start + 7 * HOUR;
    expect(await node.spend(2.5)).toBe(200);
    node.clock.now = start + 8 * HOUR - 1;
    expect(await node.spend(0)).toBe(402);
    node.clock.now = start + 8 * HOUR;
    expect(await node.spend(5)).toBe(200);
    expect(await node.spend(0)).toBe(402);
    expect(node.rows().map((row) => row.window_start)).toEqual([start, start, start + 8 * HOUR]);
  });

  it("opens with a paid call that goes out, and not with a free or a refused one", async () => {
    const local = await llama();
    const node = await gateway({ llamaServerPort: local.port });
    const start = node.clock.now;
    expect(await statusOf(node.call({ as: "local" }))).toBe(200);
    node.clock.now = start + HOUR;
    expect(await node.spend(5)).toBe(200);
    node.clock.now = start + 9 * HOUR - 1;
    expect(await node.spend(0)).toBe(402);
    node.clock.now = start + 20 * HOUR;
    expect(await node.spend(0)).toBe(200);
    const starts = node.rows().map((row) => row.window_start);
    expect(starts).toEqual([null, start + HOUR, start + 20 * HOUR]);
    local.stop();
  });

  it("a clock that goes back does not leave the window of a later time open", async () => {
    const node = await gateway();
    expect(await node.spend(5)).toBe(200);
    node.clock.now -= 48 * HOUR;
    expect(await node.spend(5)).toBe(200);
    expect(await node.spend(0)).toBe(402);
  });
});

describe("the limit of a week", () => {
  /** Day of March 2026 (the 9th is a Monday) and hour. */
  const at = (day: number, hour: number) => new Date(2026, 2, day, hour).getTime();

  it("C-10 refuses a paid call once the windows of the week have cost maxWeeklyBudget", async () => {
    const local = await llama();
    const node = await gateway({ routing: priced(RATE, 5, 10), llamaServerPort: local.port });
    for (const day of [9, 11]) {
      node.clock.now = at(day, 12);
      expect(await node.spend(5)).toBe(200);
    }
    // The window is spent as well: the longer wait is the one to know of.
    expect(await outcomeOf(node.call())).toBe("egress.weekly_limit");
    node.clock.now = at(15, 23);
    expect(await outcomeOf(node.call())).toBe("egress.weekly_limit");
    expect([node.dialled.length, node.rows().length, node.begun.length]).toEqual([2, 2, 2]);
    expect(await statusOf(node.call({ as: "local" }))).toBe(200);
    node.clock.now = at(16, 0);
    expect(await node.spend(0)).toBe(200);
    local.stop();
  });

  it.each<[string, [number, number], [number, number], string | number]>([
    ["from Monday 00:00", [9, 0], [15, 23], "egress.weekly_limit"],
    ["not from Sunday", [8, 23], [9, 8], 200],
    // In this week the clocks change: 167 hours.
    ["a week of 167 hours", [23, 0], [29, 23], "egress.weekly_limit"],
    ["the Monday after it", [29, 12], [30, 0], 200],
  ])("C-10 is a week on the machine's clock: %s", async (_, spentAt, askedAt, expected) => {
    const node = await gateway({ routing: priced(RATE, 5, 5), clock: { now: at(...spentAt) } });
    expect(await node.spend(5)).toBe(200);
    node.clock.now = at(...askedAt);
    expect(await outcomeOf(node.call())).toBe(expected);
  });

  it("C-10 counts a call by its own time, when its window began in the week before", async () => {
    const node = await gateway({ routing: priced(RATE, 5, 2), clock: { now: at(8, 22) } });
    expect(await node.spend(2)).toBe(200);
    node.clock.now = at(9, 1);
    expect(await node.spend(2)).toBe(200);
    expect(await outcomeOf(node.call())).toBe("egress.weekly_limit");
  });
});

describe("the budget that hn status shows", () => {
  const at = (day: number, hour: number) => new Date(2026, 2, day, hour).getTime();

  it("C-10 has nothing left exactly when the gateway refuses", async () => {
    const node = await gateway({ routing: priced(RATE, 5, 8), clock: { now: at(23, 12) } });
    const steps: [hours: number, usd: number][] = [
      [0, 2.5],
      [1, 2.5],
      [2, 0],
      [8, 2.9],
      [9, 0.1],
      [10, 0],
      [16, 0],
      [24 * 7, 1],
    ];
    const seen: string[] = [];
    for (const [hours, usd] of steps) {
      node.clock.now = at(23, 12) + hours * HOUR;
      const { window, week } = node.egress.budget();
      const isLeft = (of: typeof window | typeof week) => of.spent < (of.limit ?? 0);
      const expected = isLeft(week)
        ? isLeft(window)
          ? 200
          : "egress.window_limit"
        : "egress.weekly_limit";
      node.next.usd = usd;
      const outcome = await outcomeOf(node.call());
      expect(outcome).toBe(expected);
      seen.push(String(outcome));
    }
    // Each answer came up, so the comparison was not empty.
    expect(new Set(seen)).toEqual(new Set(["200", "egress.window_limit", "egress.weekly_limit"]));
  });

  it("resets when the gateway takes paid calls again, also in a week of 167 hours", async () => {
    const node = await gateway({ routing: priced(RATE, 5, 10), clock: { now: at(23, 12) } });
    expect(await node.spend(5)).toBe(200);
    expect(node.egress.budget()).toEqual({
      window: { limit: 5, spent: 5, resetsAt: at(23, 20) },
      week: { limit: 10, spent: 5, resetsAt: at(30, 0) },
    });
    for (const [resetsAt, usd] of [
      [node.egress.budget().window.resetsAt ?? 0, 5],
      [node.egress.budget().week.resetsAt, 0],
    ] as const) {
      node.clock.now = resetsAt - 1;
      expect(await node.spend(0)).toBe(402);
      node.clock.now = resetsAt;
      expect(await node.spend(usd)).toBe(200);
    }
  });

  it("only reads: it opens no window and logs nothing", async () => {
    const node = await gateway();
    const none = { limit: 5, spent: 0, resetsAt: null };
    expect(node.egress.budget().window).toEqual(none);
    node.clock.now += HOUR;
    expect(node.egress.budget().window).toEqual(none);
    expect([node.rows(), node.faults]).toEqual([[], []]);
    expect(await node.spend(1)).toBe(200);
    expect(node.rows()[0]?.window_start).toBe(node.clock.now);
  });

  it("has no limit where none is set", async () => {
    const node = await gateway({ routing: { ...priced(RATE), maxWeeklyBudget: undefined } });
    expect(node.egress.budget().week.limit).toBeNull();
    const without = await gateway({ routing: {} });
    expect(without.egress.budget().window.limit).toBeNull();
  });
});

describe("both limits", () => {
  it.each<[string, number | null | undefined, number | null | undefined, string]>([
    ["a budget of 0", 0, 20, "egress.window_limit"],
    ["a weekly budget of 0", 5, 0, "egress.weekly_limit"],
  ])("C-10 refuse the first paid call with %s", async (_, budget, weekly, code) => {
    const node = await gateway({ routing: priced(RATE, budget, weekly) });
    expect(await outcomeOf(node.call())).toBe(code);
    node.clock.now += 1;
    expect(await outcomeOf(node.call())).toBe(code);
    expect([node.dialled, node.begun, node.rows()]).toEqual([[], [], []]);
    expect(node.faults).toHaveLength(1);
  });

  it.each([null, undefined])("C-10 allow nothing paid when the amount is %p", async (none) => {
    const weekly = await gateway({ routing: { ...priced(RATE), maxWeeklyBudget: none } });
    expect(await outcomeOf(weekly.call())).toBe("egress.weekly_limit");
    // An active file has a maxBudget, so only a local tier with a price can lack it.
    const local = await llama();
    const file = { ...priced(RATE), status: "draft", maxBudget: none };
    file.tiers.local.pricePerMtokUsd = { input: 1, output: 0 };
    const node = await gateway({ routing: file, llamaServerPort: local.port });
    expect(await outcomeOf(node.call({ as: "local" }))).toBe("egress.window_limit");
    expect([node.begun, node.rows()]).toEqual([[], []]);
    local.stop();
  });

  it("C-26 are told to onFault once for each window and week", async () => {
    const node = await gateway({ routing: priced(RATE, 5, 10) });
    for (const hours of [0, 8]) {
      node.clock.now += hours * HOUR;
      expect(await node.spend(5)).toBe(200);
      for (let i = 0; i < 3; i++) expect(await node.spend(0)).toBe(402);
    }
    const codes = node.faults.map((f) => (f as EgressError).code);
    expect(codes).toEqual(["egress.window_limit", "egress.weekly_limit"]);
    expect(node.faults[0]).toBeInstanceOf(EgressError);
  });

  it("C-10 still hold after a restart", async () => {
    const first = await gateway({ routing: priced(RATE, 5, 10) });
    expect(await first.spend(5)).toBe(200);
    const second = await gateway({ routing: priced(RATE, 5, 10), store: first.store });
    expect(await outcomeOf(second.call())).toBe("egress.window_limit");
    second.clock.now += 8 * HOUR;
    expect(await second.spend(5)).toBe(200);
    const third = await gateway({ routing: priced(RATE, 5, 10), store: first.store });
    expect(await outcomeOf(third.call())).toBe("egress.weekly_limit");
  });

  it.each(["beside it", "after hostd died"])(
    "C-10 counts the reserved amount of a call that is still open: %s",
    async (when) => {
      // A dollar for each byte: what one open request reserves is over the budget.
      const routing = priced({ input: 1e6, output: 0 });
      const sent = Promise.withResolvers<void>();
      const reply = () => {
        sent.resolve();
        return new Promise<Response>(() => {});
      };
      const first = await gateway({ routing, reply });
      void first.call();
      await Promise.race([sent.promise, Bun.sleep(1000)]);
      const next = when === "beside it" ? first : await gateway({ routing, store: first.store });
      const response = await Promise.race([next.call(), Bun.sleep(500)]);
      expect(response?.status).toBe(402);
    },
  );

  it("C-10 sends no paid request when the sums cannot be read", async () => {
    const node = await gateway();
    node.store.close();
    expect(await statusOf(node.call())).toBe(502);
    expect([node.dialled, node.begun]).toEqual([[], []]);
    expect(node.faults).toHaveLength(1);
  });
});

describe("a gateway with another setup", () => {
  const ONE = { input: 1, output: 1 };
  const setupWith = (maxBudget: number, maxWeeklyBudget: number) => ({
    routing: priced(ONE, maxBudget, maxWeeklyBudget),
    providers: new Map([["example-cloud", { url: "https://api.example.com/v1" }]]),
  });

  it("C-03 counts on in the same log: higher budgets forget nothing that is spent", async () => {
    const node = await gateway({ routing: priced(ONE, 1, 1) });
    expect(await node.spend(1)).toBe(200);
    expect(await node.spend(1)).toBe(402);
    const higher = node.egress.with(setupWith(3, 3));
    expect(higher.budget()).toMatchObject({ window: { limit: 3, spent: 1 }, week: { spent: 1 } });
    expect(await statusOf(ask(higher))).toBe(200);
  });

  it("C-03 the run under way stops at a lower budget and gets nothing of a higher one", async () => {
    const node = await gateway({ routing: priced(ONE, 2, 2) });
    expect(await node.spend(1)).toBe(200);
    const raised = node.egress.within(node.egress.with(setupWith(9, 9)));
    expect(raised.budget()).toMatchObject({ window: { limit: 2 }, week: { limit: 2 } });
    const lowered = node.egress.within(node.egress.with(setupWith(1, 9)));
    expect(await statusOf(ask(lowered))).toBe(402);
    expect(node.dialled).toHaveLength(1);
  });
});
