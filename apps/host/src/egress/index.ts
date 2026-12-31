/**
 * hostd module `egress`: the only way out of this node. Owning workstream: WS03. Constraints: C-03, C-04, C-09, C-21.
 * Architecture: docs/architecture/07-sandbox-and-egress.md, ADR-0018 (see CONSTRAINTS.md for rules).
 */
import type { ModelRouting } from "@hn/spec-schema";
import { type EgressEntry, EgressLog, type Outcome, weekEnd, weekStart, windowEnd } from "./audit";
import { chatBody } from "./chat";
import { localDial, remoteDial } from "./dial";
import { isKeyFor } from "./providers";
import { loadRouting, routeOf } from "./routing";
import {
  type Budget,
  type ChildRuns,
  type Dial,
  EgressError,
  type EgressErrorCode,
  type EgressOptions,
  MAX_BODY_BYTES,
  type ModelSetup,
  type Outbound,
  type Remote,
} from "./types";
import { costOf, UsageReader } from "./usage";

export {
  isKeyFor,
  isProviderAddress,
  isSetupKey,
  keyRefFor,
  loadProviders,
  providersIn,
} from "./providers";
export { isMorePrivate, routeOf } from "./routing";
export * from "./types";

type LimitCode = Extract<EgressErrorCode, `${string}_limit`>;

const CHAT_PATH = "/llm/v1/chat/completions";
const CHAT_RETURNED = ["content-type"];
const MCP_PATH = /^\/mcp\/([^/]+)$/;
const MCP_METHODS = ["POST", "GET", "DELETE"];
const MCP_SENT = [
  "accept",
  "content-type",
  "mcp-session-id",
  "mcp-protocol-version",
  "last-event-id",
];
const MCP_RETURNED = ["content-type", "mcp-session-id"];

/** Fixed text: whatever the server said could hold a secret or the request (C-21, C-26). */
const fail = (status: number, code?: EgressErrorCode): Response =>
  Response.json({ error: { message: "the gateway gave no answer", code } }, { status });

function pick(headers: Headers, names: readonly string[]): Record<string, string> {
  const picked: Record<string, string> = {};
  for (const name of names) {
    const value = headers.get(name);
    if (value !== null) picked[name] = value;
  }
  return picked;
}

/** Undefined when there is more than the gateway takes. */
async function readBody(request: Request): Promise<Uint8Array | undefined> {
  const parts: Uint8Array[] = [];
  let size = 0;
  for await (const part of request.body ?? []) {
    size += part.length;
    if (size > MAX_BODY_BYTES) return undefined;
    parts.push(part);
  }
  return Buffer.concat(parts);
}

export class Egress {
  readonly #options: EgressOptions;
  readonly #models: ModelSetup;
  readonly #log: EgressLog;
  readonly #dialRemote: Dial;
  /** The start of the last window and week whose limit has been told. */
  readonly #reported = new Map<LimitCode, number>();

  /** Without `models` it reads the routing file, once. */
  constructor(options: EgressOptions, models?: ModelSetup) {
    this.#options = options;
    const { routingFile, providers, llamaServerPort } = options;
    this.#models = models ?? {
      routing: loadRouting(routingFile),
      providers,
      ...(llamaServerPort !== undefined && { llamaServerPort }),
    };
    this.#log = new EgressLog(options.store, options.now);
    this.#dialRemote = options.dialRemote ?? remoteDial();
  }

  /**
   * A gateway with another setup, which counts on in the same log, so nothing that is spent is forgotten (ADR-0047).
   * This one stays as it is, for the run that began with it (ADR-0055).
   */
  with(models: ModelSetup, secret = this.#options.secret): Egress {
    return new Egress({ ...this.#options, secret }, models);
  }

  /** This gateway, but it stops at the budgets of the other one where those are lower. */
  within(other: Egress): Egress {
    const { routing } = this.#models;
    if (!routing) return this;
    const [maxBudget, maxWeeklyBudget] = (["maxBudget", "maxWeeklyBudget"] as const).map((name) =>
      Math.min(routing[name] ?? 0, other.routing?.[name] ?? 0),
    );
    return this.with({ ...this.#models, routing: { ...routing, maxBudget, maxWeeklyBudget } });
  }

  /** What the routing says. Undefined when it is missing or invalid. A draft is not fit for use. */
  get routing(): ModelRouting | undefined {
    return this.#models.routing;
  }

  /** What paid calls may cost and have cost. Only reads: it opens no window (ADR-0047). */
  budget(): Budget {
    const { window, week } = this.#spending(this.#options.now());
    const { start } = window;
    return {
      window: {
        limit: window.limit,
        spent: window.spent,
        resetsAt: start === undefined ? null : windowEnd(start),
      },
      week: { limit: week.limit, spent: week.spent, resetsAt: weekEnd(week.start) },
    };
  }

  /** `/llm/*`: a model call of a child. Always gives a response, whose errors have fixed texts. */
  llm(request: Request, child: ChildRuns): Promise<Response> {
    return this.#guard(async () => {
      if (new URL(request.url).pathname !== CHAT_PATH) return fail(404);
      if (request.method !== "POST") return fail(405);
      const { headers, signal } = request;
      const handle = headers.get("x-hn-run") ?? "";
      if (!child.run(handle)) return fail(403);
      const given = await readBody(request);
      if (!given) return fail(413);
      // Only now: while the body came in, the run could have ended or read more private data. No await from here until
      // the request is on its way (C-04, C-10).
      const run = child.run(handle);
      if (!run) return fail(403);
      const route = routeOf(this.routing, headers.get("x-hn-job"), headers.get("x-hn-tier"), run);
      if (!route) return fail(403);
      const chat = chatBody(given, route.model);
      if (!chat) return fail(400);

      const entry = { route: "llm", runId: run.id } as const;
      const accept = chat.isStream ? "text/event-stream" : "application/json";
      const sent = { accept, "content-type": "application/json" };
      const out = { method: "POST", headers: sent, body: chat.bytes, signal };
      const send = (dial: Dial, to: Pick<Outbound, "url" | "headers">) => {
        const isPaid = route.price.input + route.price.output > 0;
        const window = isPaid ? this.#window() : null;
        if (typeof window === "string") return fail(402, window);
        const charge = run.begin(isPaid);
        if (!charge) return fail(402);
        const usage = new UsageReader(chat.isStream);
        const cost = (outcome: Outcome, bytesIn: number) =>
          costOf(route, outcome, usage.tokens(), chat.bytes.length, bytesIn);
        return this.#send(entry, dial, { ...out, ...to }, CHAT_RETURNED, {
          usage,
          window,
          cost,
          charge,
        });
      };
      if (route.isLocal) {
        const { llamaServerPort: port } = this.#models;
        if (port === undefined) return fail(503);
        const url = new URL(`http://127.0.0.1:${port}/v1/chat/completions`);
        return send(localDial(port), { url, headers: sent });
      }
      const remote = this.#models.providers.get(route.provider);
      const authorized = remote && this.#authorize(remote, out.headers);
      if (!authorized) return fail(403);
      const url = new URL(`${remote.url.replace(/\/$/, "")}/chat/completions`);
      return send(this.#dialRemote, { url, headers: authorized });
    });
  }

  /** `/mcp/<server id>`: a call of the host's own MCP client. No child can get here (C-02). */
  mcp(request: Request, runId: string): Promise<Response> {
    return this.#guard(async () => {
      const { method, headers, signal } = request;
      const { pathname, search } = new URL(request.url);
      const id = search ? undefined : MCP_PATH.exec(pathname)?.[1];
      const remote = id === undefined ? undefined : this.#options.mcpServers.get(id);
      if (!remote) return fail(404);
      if (!MCP_METHODS.includes(method)) return fail(405);
      const body = await readBody(request);
      if (!body) return fail(413);
      const authorized = this.#authorize(remote, pick(headers, MCP_SENT));
      if (!authorized) return fail(403);
      const out = { method, url: new URL(remote.url), headers: authorized, signal };
      const sent = body.length > 0 ? { ...out, body } : out;
      return this.#send({ route: "mcp", runId }, this.#dialRemote, sent, MCP_RETURNED);
    });
  }

  /** The start of the window that a paid request belongs to, or the limit that all runs together have reached. */
  #window(): number | LimitCode {
    const now = this.#options.now();
    const { window, week } = this.#spending(now);
    // Not `<` turned around: a sum that is no number must refuse. Without an amount there is nothing to spend.
    if (!(week.spent < (week.limit ?? 0))) return this.#reached("egress.weekly_limit", week.start);
    if (!(window.spent < (window.limit ?? 0)))
      return this.#reached("egress.window_limit", window.start ?? 0);
    return window.start ?? now;
  }

  /** The sums that the limits hold against. `budget` shows the same ones. */
  #spending(now: number) {
    const { maxBudget, maxWeeklyBudget } = this.routing ?? {};
    const window = this.#log.windowStart(now);
    const week = weekStart(now);
    return {
      window: {
        limit: maxBudget ?? null,
        spent: window === undefined ? 0 : this.#log.spentInWindow(window),
        start: window,
      },
      week: { limit: maxWeeklyBudget ?? null, spent: this.#log.spentInWeek(week), start: week },
    };
  }

  /** Tells it once for each window and week, because agentd can ask without end. */
  #reached(code: LimitCode, start: number): LimitCode {
    if (this.#reported.get(code) !== start) {
      this.#reported.set(code, start);
      this.#fault(new EgressError(code, "the budget is spent"));
    }
    return code;
  }

  async #guard(answer: () => Promise<Response>): Promise<Response> {
    try {
      return await answer();
    } catch (error) {
      this.#fault(error);
      return fail(502);
    }
  }

  /** Adds the server's own token. Undefined when it should have one and there is none for this address. */
  #authorize(remote: Remote, headers: Record<string, string>): Record<string, string> | undefined {
    const { secretRef } = remote;
    if (secretRef === undefined) return headers;
    if (!isKeyFor(remote)) return undefined;
    const secret = this.#options.secret(secretRef);
    return secret && { ...headers, authorization: `Bearer ${secret.reveal()}` };
  }

  /** The one place where something leaves: logged first, then sent. */
  async #send(
    entry: Pick<EgressEntry, "route" | "runId">,
    dial: Dial,
    out: Outbound,
    returned: readonly string[],
    meter?: Meter,
  ): Promise<Response> {
    let seq: number;
    try {
      // As if it got no answer: that is what counts when hostd stops before the end (ADR-0047).
      const cost = meter?.cost("unreachable", 0) ?? null;
      seq = this.#log.begin({
        ...entry,
        url: out.url,
        bytesOut: out.body?.length ?? 0,
        cost,
        windowStart: meter?.window ?? null,
      });
    } catch (error) {
      this.#fault(error);
      meter?.charge(0);
      return fail(503);
    }
    const seen: Seen = { status: null, bytes: 0, usage: meter?.usage };
    let isOpen = true;
    const end = (reason: Outcome) => {
      if (!isOpen) return;
      isOpen = false;
      out.signal?.removeEventListener("abort", onAbort);
      const outcome = reason !== "complete" && out.signal?.aborted ? "cancelled" : reason;
      const cost = meter?.cost(outcome, seen.bytes) ?? null;
      try {
        this.#log.end(seq, outcome, seen.status, seen.bytes, cost);
      } catch (error) {
        this.#fault(error);
      }
      if (cost !== null) meter?.charge(cost);
    };
    // Also when nobody reads the answer any more.
    const onAbort = () => end("cancelled");
    out.signal?.addEventListener("abort", onAbort);
    if (out.signal?.aborted) {
      onAbort();
      return fail(502);
    }

    let response: Response;
    try {
      response = await dial(out);
    } catch (error) {
      if (!(error instanceof EgressError)) this.#fault(error);
      const isRefused = error instanceof EgressError && error.code === "egress.address_refused";
      end(isRefused ? "refused" : "unreachable");
      return fail(isRefused ? 403 : 502);
    }
    const { status, body } = response;
    seen.status = status;
    if (!response.ok) {
      end("discarded");
      await body?.cancel().catch(() => {});
      // A redirect is not followed and not passed on: its target is the server's choice (C-03).
      return fail(status >= 400 ? status : 502);
    }
    if (!body) end("complete");
    const headers = pick(response.headers, returned);
    return new Response(body && watched(body, seen, end), { status, headers });
  }

  #fault(error: unknown): void {
    try {
      this.#options.onFault?.(error);
    } catch {
      // Nobody is left to tell.
    }
  }
}

interface Seen {
  status: number | null;
  bytes: number;
  usage: UsageReader | undefined;
}

/** What a model call needs to know of its answer. */
interface Meter {
  usage: UsageReader;
  /** When the window of a paid request began. */
  window: number | null;
  /** USD, by what is known so far. */
  cost: (outcome: Outcome, bytesIn: number) => number;
  /** Called once, with USD. */
  charge: (usd: number) => void;
}

/** The same bytes, no faster than they are read, counted in `seen`. */
function watched(
  body: ReadableStream<Uint8Array>,
  seen: Seen,
  end: (outcome: Outcome) => void,
): ReadableStream {
  const reader = body.getReader();
  // Hears that the answer broke off also when nobody reads it. Later, so that a part just read is counted first.
  reader.closed.catch(() => setImmediate(() => end("cut")));
  return new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        const next = await reader.read().catch(() => undefined);
        if (next?.value) {
          seen.bytes += next.value.length;
          seen.usage?.add(next.value);
          controller.enqueue(next.value);
          return;
        }
        end(next ? "complete" : "cut");
        if (next) controller.close();
        else controller.error(new EgressError("egress.unreachable", "the answer broke off"));
      },
      async cancel() {
        end("cancelled");
        await reader.cancel().catch(() => {});
      },
    },
    { highWaterMark: 0 },
  );
}
