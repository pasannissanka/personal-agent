/** The daily limit: what all runs of one local day cost together, held in the audit log (C-10). */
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
  return { egress, store, clock, begun, charges, faults, dialled, call, spend, rows };
}

const priced = (small: { input: number; output: number }, maxBudget = 5) => {
  const file = activeRouting();
  file.tiers.small.pricePerMtokUsd = small;
  return { ...file, maxBudget };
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

  it("has a column and an index for the day's sum", async () => {
    const store = await tempStore();
    const columns = store.all("SELECT * FROM pragma_table_info('egress_log') WHERE name = 'cost'");
    expect(columns).toMatchObject([{ type: "REAL", notnull: 0 }]);
    const indexed = store.all(
      "SELECT c.name FROM pragma_index_list('egress_log') i, pragma_index_info(i.name) c",
    );
    expect(indexed.map((c) => c.name)).toContain("at");
  });
});

describe("the daily limit", () => {
  it("C-10 refuses a paid call once all runs of the day have cost maxBudget", async () => {
    const local = await llama();
    const node = await gateway({ llamaServerPort: local.port });
    expect(await node.spend(2.5, { run: "run-a" })).toBe(200);
    expect(await node.spend(2.5, { run: "run-b" })).toBe(200);
    const refused = await node.call({ run: "run-c" });
    expect(refused.status).toBe(402);
    const body = await refused.json();
    expect(body).toEqual({ error: { message: expect.any(String), code: "egress.daily_limit" } });
    const again = await node.call({ as: "large", body: { messages: [], temperature: 1 } });
    expect([again.status, await again.json()]).toEqual([402, body]);
    expect([node.dialled.length, node.rows().length, node.begun.length]).toEqual([2, 2, 2]);
    expect(await statusOf(node.call({ as: "local" }))).toBe(200);
    local.stop();
  });

  it("C-10 refuses the first paid call with a budget of 0", async () => {
    const node = await gateway({ routing: priced({ input: 1, output: 1 }, 0) });
    expect(await statusOf(node.call())).toBe(402);
    expect([node.dialled, node.begun]).toEqual([[], []]);
  });

  it.each(["null", "missing"])("C-10 counts a %s maxBudget as 0", async (how) => {
    const local = await llama();
    const file = activeRouting();
    file.status = "draft";
    file.maxBudget = how === "null" ? null : undefined;
    file.tiers.local.pricePerMtokUsd = { input: 1, output: 0 };
    const node = await gateway({ routing: file, llamaServerPort: local.port });
    expect(await statusOf(node.call({ as: "local" }))).toBe(402);
    expect([node.begun, node.rows()]).toEqual([[], []]);
    local.stop();
  });

  /** Month from 0, as in Date. */
  type At = [month: number, day: number, hour: number, minute: number];
  const at = ([month, day, hour, minute]: At) => new Date(2026, month, day, hour, minute).getTime();
  it.each<[string, At, At, number]>([
    ["all of one day", [2, 10, 0, 0], [2, 10, 23, 59], 402],
    ["up to midnight", [2, 10, 23, 59], [2, 11, 0, 0], 200],
    ["a day of 23 hours", [2, 28, 23, 30], [2, 29, 0, 30], 200],
    ["a day of 25 hours", [9, 25, 0, 30], [9, 25, 23, 30], 402],
  ])("C-10 counts the local day: %s", async (_, spentAt, askedAt, expected) => {
    const node = await gateway({ clock: { now: at(spentAt) } });
    expect(await node.spend(5)).toBe(200);
    expect(await node.spend(0)).toBe(402);
    node.clock.now = at(askedAt);
    expect(await node.spend(0)).toBe(expected);
  });

  it("C-26 tells onFault once for each local day", async () => {
    const node = await gateway();
    for (const day of [10, 11]) {
      node.clock.now = new Date(2026, 2, day, 12).getTime();
      expect(await node.spend(5)).toBe(200);
      for (let i = 0; i < 3; i++) expect(await node.spend(0)).toBe(402);
    }
    expect(node.faults.map((f) => (f as EgressError).code)).toEqual([
      "egress.daily_limit",
      "egress.daily_limit",
    ]);
    expect(node.faults[0]).toBeInstanceOf(EgressError);
  });

  it("C-10 still holds after a restart", async () => {
    const first = await gateway();
    expect(await first.spend(5)).toBe(200);
    const second = await gateway({ store: first.store });
    expect(await second.spend(0)).toBe(402);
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

  it("C-10 sends no paid request when the day's sum cannot be read", async () => {
    const node = await gateway();
    node.store.close();
    expect(await statusOf(node.call())).toBe(502);
    expect([node.dialled, node.begun]).toEqual([[], []]);
    expect(node.faults).toHaveLength(1);
  });
});
