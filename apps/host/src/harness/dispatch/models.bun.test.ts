/** Model calls on the child's socket (ADR-0042). */
import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { Duplex } from "node:stream";
import { IpcHostEvent, type ModelRouting } from "@hn/spec-schema";
import { type ChildRuns, type Dial, Egress } from "../../egress/index";
import { MAX_MODEL_CALLS } from "./index";
import {
  ARGS,
  type Frame,
  type Json,
  newId,
  READ,
  RUN,
  request,
  setup,
  tempStore,
  type Wire,
} from "./setup.bun.test";

const BODY = JSON.stringify({
  messages: [{ role: "user", content: "Say hello to the example persona." }],
  stream: true,
});
const CHAT = { job: "main_agent", tier: "small", body: BODY };
const FORGED = `rh_${"z".repeat(22)}`;
const ACK = { status: "ack" };
const OK = { status: "ok" };
const answered = (http_status: number) => ({ status: "answered", http_status });
const denied = (code: string) => ({ status: "denied", code });

/** A model answer that the test writes part by part. */
function answer(status = 200) {
  let out!: ReadableStreamDefaultController<Uint8Array>;
  const cancelled = Promise.withResolvers<void>();
  const body = new ReadableStream<Uint8Array>({
    start: (c) => {
      out = c;
    },
    cancel: () => cancelled.resolve(),
  });
  return {
    response: new Response(body, { status }),
    cancelled: cancelled.promise,
    write: (part: string | Uint8Array) => out.enqueue(Buffer.from(part as string)),
    end: () => out.close(),
    fail: () => out.error(new Error("synthetic")),
  };
}

type Call = ReturnType<typeof answer> & { request: Request; child: ChildRuns };

/** An Egress whose answers the test holds. `next()` is the next call of it. */
function gateway(reply: (call: Call) => Response | Promise<Response> = (c) => c.response) {
  const calls: Call[] = [];
  let taken = 0;
  let wake = () => {};
  const llm = (req: Request, child: ChildRuns) => {
    const call = { request: req, child, ...answer() };
    calls.push(call);
    wake();
    return Promise.resolve(reply(call));
  };
  /** Fails, rather than hangs, when the host never calls. */
  const next = async (): Promise<Call> => {
    let timer: Timer | undefined;
    while (calls.length <= taken) {
      await new Promise<void>((resolve, reject) => {
        wake = resolve;
        timer = setTimeout(() => reject(new Error("egress.llm was not called")), 500);
      });
      clearTimeout(timer);
    }
    return calls[taken++] as Call;
  };
  return { llm, calls, next };
}
type Gateway = ReturnType<typeof gateway>;

const post = (wire: Wire, handle: string, call_id = newId()) => ({
  call_id,
  id: wire.post("model.call", { handle, call_id, ...CHAT }),
});
/** A call that has reached the gateway. */
async function open(g: Gateway, wire: Wire, handle: string) {
  const sent = post(wire, handle);
  return { ...sent, ...(await g.next()) };
}
const cancel = (wire: Wire, handle: string, call_id: string) =>
  wire.send({ jsonrpc: "2.0", method: "model.cancel", params: { handle, call_id } });

/** Reads until each of `ids` has its answer, and accepts a run.cancel on the way. */
async function until(wire: Wire, ...ids: number[]) {
  const results = new Map<number, Frame>();
  const chunks: Frame[] = [];
  while (!ids.every((id) => results.has(id))) {
    const frame = await wire.next();
    if (frame.method === "run.cancel") wire.ack(frame.id);
    else if (frame.method === "model.chunk") {
      expect(IpcHostEvent.safeParse(frame).success).toBe(true);
      chunks.push(frame.params);
    } else if (frame.method === undefined) results.set(frame.id, frame.result ?? frame.error);
  }
  const pieces = chunks.map((c) => c.data as string);
  return { results: ids.map((id) => results.get(id)), chunks, pieces };
}
async function nextPiece(wire: Wire) {
  const frame = await wire.next();
  expect(frame).toMatchObject({ method: "model.chunk" });
  return frame.params.data as string;
}
/** The next frame is the answer of a tool call, so nothing else was on its way. */
async function nothingBut(wire: Wire, handle: string) {
  const id = wire.post("tool.call", { handle, call_id: newId(), tool: READ, args: ARGS });
  expect(await wire.next()).toMatchObject({ id, result: OK });
}
async function start(reply?: Parameters<typeof gateway>[0]) {
  const g = gateway(reply);
  const n = await setup({ egress: g });
  return { g, n, ...(await n.running()) };
}

describe("model calls", () => {
  test("a call reaches Egress.llm as a POST with handle, job, tier and body, and its own signal", async () => {
    const { g, wire, handle } = await start();
    const first = await open(g, wire, handle);
    const second = await open(g, wire, handle);
    const { request: sent } = first;
    expect(sent.method).toBe("POST");
    expect(new URL(sent.url).pathname).toBe("/llm/v1/chat/completions");
    expect(sent.headers.get("x-hn-run")).toBe(handle);
    expect(sent.headers.get("x-hn-job")).toBe("main_agent");
    expect(sent.headers.get("x-hn-tier")).toBe("small");
    expect(await sent.text()).toBe(BODY);
    expect(sent.signal).not.toBe(second.request.signal);
    expect([sent.signal.aborted, second.request.signal.aborted]).toEqual([false, false]);
    expect(g.calls).toHaveLength(2);
  });

  test("the parts of a 2xx answer come back as model.chunk events, then answered", async () => {
    const { g, wire, handle } = await start();
    const call = await open(g, wire, handle);
    call.write("Hello, ");
    expect(await nextPiece(wire)).toBe("Hello, ");
    call.write("example persona.");
    call.end();
    const { chunks, results } = await until(wire, call.id);
    expect(chunks).toEqual([{ handle, call_id: call.call_id, data: "example persona." }]);
    expect(results).toEqual([answered(200)]);
  });

  test("a long part is split, and a character cut between two parts is put together", async () => {
    const { g, wire, handle } = await start();
    const call = await open(g, wire, handle);
    // An odd start, so that a cut every 16384 code units would go through a surrogate pair.
    const long = `a${"🧪".repeat(20_000)}`;
    const rest = Buffer.from("Zoë 試験 🧪");
    const cut = rest.indexOf(Buffer.from("試")) + 1;
    call.write(long);
    call.write(rest.subarray(0, cut));
    call.write(rest.subarray(cut));
    call.end();
    const { pieces, results } = await until(wire, call.id);
    expect(pieces.join("")).toBe(long + rest.toString());
    for (const piece of pieces) {
      expect(piece.length).toBeLessThanOrEqual(16384);
      // No half of a surrogate pair: agentd encodes each piece by itself.
      expect(piece).not.toMatch(/\p{Surrogate}/u);
    }
    expect(results).toEqual([answered(200)]);
  });

  test.each([
    ["an empty body", () => new Response("")],
    ["no body", () => new Response(null, { status: 204 })],
  ])("an answer with %s has no chunk", async (_, reply) => {
    const { g, wire, handle } = await start(reply);
    const call = await open(g, wire, handle);
    const { pieces, results } = await until(wire, call.id);
    expect(pieces).toEqual([]);
    expect(results).toEqual([answered(reply().status)]);
  });

  test.each([403, 429, 502, 503])(
    "an answer of %i has no chunk, and its body is cancelled",
    async (status) => {
      let cancelled: Promise<void> | undefined;
      const { g, wire, handle } = await start(() => {
        const failed = answer(status);
        failed.write("synthetic provider text");
        cancelled = failed.cancelled;
        return failed.response;
      });
      const call = await open(g, wire, handle);
      const { pieces, results } = await until(wire, call.id);
      expect(pieces).toEqual([]);
      expect(results).toEqual([answered(status)]);
      await cancelled;
    },
  );

  test("a body that breaks off after pieces is answered 502", async () => {
    const { g, wire, handle } = await start();
    const call = await open(g, wire, handle);
    call.write("Hel");
    expect(await nextPiece(wire)).toBe("Hel");
    call.fail();
    expect((await until(wire, call.id)).results).toEqual([answered(502)]);
  });

  test("an Egress.llm that rejects is IPC_INTERNAL and a fault", async () => {
    const faults: unknown[] = [];
    const error = new Error("synthetic gateway failure");
    const g = gateway(() => Promise.reject(error));
    const n = await setup({ egress: g, onFault: (e) => faults.push(e) });
    const { wire, handle } = await n.running();
    const call = await open(g, wire, handle);
    const [result] = (await until(wire, call.id)).results;
    expect(result).toMatchObject({ code: -32603, hn_code: "IPC_INTERNAL" });
    expect(faults).toEqual([error]);
  });
});

describe("who may call a model", () => {
  test("C-10 a forged or foreign handle is refused, and Egress.llm is not called", async () => {
    const { g, n, wire, handle: own } = await start();
    const other = await n.running();
    for (const handle of [FORGED, other.handle]) {
      const { id } = post(wire, handle);
      expect((await until(wire, id)).results).toEqual([denied("handle_invalid")]);
    }
    expect(g.calls).toHaveLength(0);
    // The control: the run's own handle does reach it.
    await open(g, wire, own);
  });

  test("C-10 the handle of a run that is over or not running is refused as expired", async () => {
    const { g, n, wire, handle } = await start();
    type Running = Awaited<ReturnType<typeof n.running>>;
    const pause = async (r: Running) => expect(await r.wire.pause(r.handle)).toEqual(ACK);
    const dead: Record<string, (run: Running) => unknown> = {
      finished: (r) => r.wire.finish(r.handle),
      expired: (r) => n.dispatch.expire(r.runId),
      paused: pause,
      cancelled: async (r) => {
        const sent = r.wire.conn.cancel(r.runId, "user");
        r.wire.ack((await r.wire.hostRequest()).id);
        await sent;
      },
      resumed: async (r) => {
        await pause(r);
        await r.wire.resume(r.runId);
      },
    };
    for (const [how, kill] of Object.entries(dead)) {
      const run = await n.running();
      await kill(run);
      const { id } = post(run.wire, run.handle);
      const [result] = (await until(run.wire, id)).results;
      expect([how, result]).toEqual([how, denied("handle_expired")]);
    }
    expect(g.calls).toHaveLength(0);
    await open(g, wire, handle);
  });

  test("C-09 child.run knows a live running run of this connection, as it is when asked", async () => {
    const run = async () => ({ status: "ok", content: 1, dataClass: "local_only" });
    const g = gateway();
    const n = await setup({ egress: g, tools: { [READ]: { run } } });
    const { wire, runId, handle } = await n.running();
    const other = await n.running();
    const { child } = await open(g, wire, handle);
    expect(child.run(handle)).toMatchObject({ id: runId, tier: "small", mark: "shareable" });
    expect(child.run(handle)?.begin).toBeFunction();
    expect(child.run(other.handle)).toBeUndefined();
    expect(child.run(FORGED)).toBeUndefined();
    await nothingBut(wire, handle);
    expect(child.run(handle)?.mark).toBe("local_only");
    n.dispatch.expire(runId);
    expect(child.run(handle)).toBeUndefined();
  });
});

describe("stopping a model call", () => {
  test("model.cancel aborts that call alone: body cancelled, answered 499, no piece after", async () => {
    const { g, wire, handle } = await start();
    const first = await open(g, wire, handle);
    const second = await open(g, wire, handle);
    first.write("one");
    expect(await nextPiece(wire)).toBe("one");
    cancel(wire, handle, first.call_id);
    expect((await until(wire, first.id)).results).toEqual([answered(499)]);
    await first.cancelled;
    expect(first.request.signal.aborted).toBe(true);
    expect(second.request.signal.aborted).toBe(false);
    await nothingBut(wire, handle);
    second.write("two");
    second.end();
    const got = await until(wire, second.id);
    expect([got.pieces, got.results]).toEqual([["two"], [answered(200)]]);
  });

  test("model.cancel before the answer begins gives 499, and cancels the body that still comes", async () => {
    const late = answer();
    const g = gateway(
      ({ request: sent }) =>
        new Promise((resolve) => {
          sent.signal.addEventListener("abort", () => resolve(late.response));
        }),
    );
    const n = await setup({ egress: g });
    const { wire, handle } = await n.running();
    const call = await open(g, wire, handle);
    cancel(wire, handle, call.call_id);
    expect((await until(wire, call.id)).results).toEqual([answered(499)]);
    await late.cancelled;
  });

  test("model.cancel with an unknown call_id or the handle of another run is ignored", async () => {
    const { g, n, wire, runId, handle } = await start();
    const other = await wire.start();
    const call = await open(g, wire, handle);
    cancel(wire, handle, newId());
    cancel(wire, other.handle, call.call_id);
    cancel(wire, FORGED, call.call_id);
    await nothingBut(wire, handle);
    expect(call.request.signal.aborted).toBe(false);
    call.write("one");
    call.end();
    const got = await until(wire, call.id);
    expect([got.pieces, got.results]).toEqual([["one"], [answered(200)]]);
    expect(n.ended).toEqual([]);
    // A model.cancel is not a run.usage: no turn and no cost.
    expect(n.dispatch.record(runId)).toMatchObject({ turns: 0, spent: 0 });
  });

  const done = (handle: string) => ({ handle, outcome: "completed", summary: "Synthetic." });

  test.each<[string, (on: Awaited<ReturnType<typeof start>>) => unknown]>([
    ["finishes", ({ wire, handle }) => wire.post("run.finish", done(handle))],
    ["is cancelled", ({ wire, runId }) => void wire.conn.cancel(runId, "user")],
    ["is expired by the host", ({ n, runId }) => n.dispatch.expire(runId)],
    ["pauses", ({ wire, handle }) => wire.post("run.pause", { handle, state: "synthetic" })],
  ])("a run that %s stops its open calls, which are answered 499", async (_, end) => {
    const on = await start();
    const calls = [
      await open(on.g, on.wire, on.handle),
      await open(on.g, on.wire, on.handle),
    ] as const;
    calls[0].write("one");
    expect(await nextPiece(on.wire)).toBe("one");
    end(on);
    const got = await until(on.wire, calls[0].id, calls[1].id);
    expect(got.results).toEqual([answered(499), answered(499)]);
    for (const call of calls) {
      await call.cancelled;
      expect(call.request.signal.aborted).toBe(true);
    }
  });

  test("the calls of a subagent stop when its parent ends", async () => {
    const { g, wire, runId, handle } = await start();
    const child = await wire.start(request({ parentId: runId }));
    const call = await open(g, wire, child.handle);
    wire.post("run.finish", done(handle));
    expect((await until(wire, call.id)).results).toEqual([answered(499)]);
    await call.cancelled;
    expect(call.request.signal.aborted).toBe(true);
  });

  test("the calls of a run that is ended as overspent stop", async () => {
    const { g, n, wire, runId, handle } = await start();
    const child = await wire.start(request({ parentId: runId }));
    // Only a run under a paused one is ended when it goes on past its limit.
    expect(await wire.pause(handle)).toEqual(ACK);
    const call = await open(g, wire, child.handle);
    for (const cost of [2, 2]) n.dispatch.spend(child.runId, { turns: 0, cost });
    expect(n.ended.map(([id]) => id)).toEqual([child.runId]);
    expect((await until(wire, call.id)).results).toEqual([answered(499)]);
    await call.cancelled;
    expect(call.request.signal.aborted).toBe(true);
  });

  test.each(["finishes", "is expired"])(
    "C-11 the last record of a subagent that %s has the charge of its open call",
    async (how) => {
      const { g, n, wire, runId } = await start();
      const child = await wire.start(request({ parentId: runId }));
      const call = await open(g, wire, child.handle);
      const charge = call.child.run(child.handle)?.begin(true);
      expect(charge).toBeFunction();
      // As the gateway does it: charged during the abort, which comes before the run is over.
      call.request.signal.addEventListener("abort", () => charge?.(0.5));
      if (how === "finishes") wire.post("run.finish", done(child.handle));
      else n.dispatch.expire(child.runId);
      await call.cancelled;
      expect(n.finals).toMatchObject([{ id: child.runId, turns: 1, spent: 0.5 }]);
      expect(n.dispatch.record(runId)).toMatchObject({ turns: 1, spent: 0.5 });
    },
  );

  test("a connection that closes stops its open calls", async () => {
    const { g, wire, handle } = await start();
    const calls = [await open(g, wire, handle), await open(g, wire, handle)];
    wire.socket.destroy();
    for (const call of calls) {
      await call.cancelled;
      expect(call.request.signal.aborted).toBe(true);
    }
  });
});

describe("limits of model calls", () => {
  test("open calls are capped for each connection: the next is answered 429", async () => {
    expect(MAX_MODEL_CALLS).toBe(8);
    const { g, n, wire, handle } = await start();
    const calls = [];
    for (let i = 0; i < MAX_MODEL_CALLS; i++) calls.push(await open(g, wire, handle));
    const over = post(wire, handle);
    expect((await until(wire, over.id)).results).toEqual([answered(429)]);
    expect(g.calls).toHaveLength(MAX_MODEL_CALLS);
    const other = await n.running();
    await open(g, other.wire, other.handle);
    calls[0]?.end();
    await until(wire, calls[0]?.id as number);
    await open(g, wire, handle);
  });

  test("a call_id that is still open is refused, and the first call goes on", async () => {
    const { g, wire, handle } = await start();
    const call = await open(g, wire, handle);
    const again = post(wire, handle, call.call_id);
    const [error] = (await until(wire, again.id)).results;
    expect(error).toMatchObject({ code: -32602, hn_code: "IPC_INVALID_PARAMS" });
    expect(g.calls).toHaveLength(1);
    expect(call.request.signal.aborted).toBe(false);
    call.end();
    expect((await until(wire, call.id)).results).toEqual([answered(200)]);
  });
});

const PART = 16_384;
/** A long answer that is made only as it is read. */
function long(parts = 256) {
  let read = 0;
  const cancelled = Promise.withResolvers<void>();
  const body = new ReadableStream<Uint8Array>(
    {
      pull(c) {
        if (read === parts) return c.close();
        read++;
        c.enqueue(new Uint8Array(PART).fill(97));
      },
      cancel: () => cancelled.resolve(),
    },
    { highWaterMark: 0 },
  );
  return { response: new Response(body), cancelled: cancelled.promise, read: () => read };
}

const turn = () => new Promise((resolve) => setImmediate(resolve));
const settle = async () => {
  for (let i = 0; i < 100; i++) await turn();
};

/** A run on a socket that takes nothing more while `stall()` holds, as when agentd does not read. */
async function slow() {
  const body = long();
  const g = gateway(() => body.response);
  const n = await setup({ egress: g });
  const frames: Frame[] = [];
  let isStalled = false;
  let held: (() => void) | undefined;
  const socket = new Duplex({
    writableHighWaterMark: PART,
    read() {},
    write(chunk, _, done) {
      frames.push(JSON.parse(chunk.toString()));
      if (isStalled) held = done;
      else done();
    },
  });
  const conn = n.dispatch.connect(socket);
  const send = (frame: Json) => socket.push(`${JSON.stringify({ jsonrpc: "2.0", ...frame })}\n`);
  const started = conn.start(request());
  const { id, params } = frames[0];
  send({ id, result: ACK });
  await started;
  const handle = params.handle as string;
  const call_id = newId();
  isStalled = true;
  send({ id: 1, method: "model.call", params: { handle, call_id, ...CHAT } });
  const call = await g.next();
  await settle();
  const drain = () => {
    isStalled = false;
    held?.();
  };
  const resultOf = async (of: number) => {
    const find = () => frames.find((f) => f.id === of && f.method === undefined);
    for (let i = 0; i < 10_000 && !find(); i++) await turn();
    return find()?.result;
  };
  return { body, call, conn, socket, frames, send, handle, call_id, drain, resultOf };
}

describe("a slow reader", () => {
  test("a socket that takes no more stops the reading, which goes on at drain", async () => {
    const s = await slow();
    expect(s.body.read()).toBeGreaterThan(0);
    expect(s.body.read()).toBeLessThanOrEqual(8);
    expect(s.socket.destroyed).toBe(false);
    s.drain();
    expect(await s.resultOf(1)).toEqual(answered(200));
    const pieces = s.frames.filter((f) => f.method === "model.chunk").map((f) => f.params.data);
    expect(pieces.join("")).toBe("a".repeat(256 * PART));
  });

  test("a tool call is answered during a long answer, not behind the whole of it", async () => {
    const s = await slow();
    const params = { handle: s.handle, call_id: newId(), tool: READ, args: ARGS };
    s.send({ id: 2, method: "tool.call", params });
    await settle();
    s.drain();
    await s.resultOf(1);
    const at = (id: number) => s.frames.findIndex((f) => f.id === id && f.method === undefined);
    expect(at(2)).toBeGreaterThan(-1);
    expect(at(2)).toBeLessThan(at(1));
    const before = s.frames.slice(0, at(2)).filter((f) => f.method === "model.chunk");
    expect(before.length).toBeLessThanOrEqual(8);
  });

  type Slow = Awaited<ReturnType<typeof slow>>;
  test.each<[string, (s: Slow) => unknown, boolean]>([
    [
      "model.cancel",
      ({ send, handle, call_id }) => send({ method: "model.cancel", params: { handle, call_id } }),
      true,
    ],
    [
      "run.finish",
      ({ send, handle }) =>
        send({
          id: 2,
          method: "run.finish",
          params: { handle, outcome: "completed", summary: "Synthetic." },
        }),
      true,
    ],
    ["a close", ({ conn }) => conn.close(), false],
  ])("%s ends the wait for drain", async (_, stop, isAnswered) => {
    const s = await slow();
    stop(s);
    await s.body.cancelled;
    expect(s.call.request.signal.aborted).toBe(true);
    if (!isAnswered) return;
    s.drain();
    expect(await s.resultOf(1)).toEqual(answered(499));
    expect(s.body.read()).toBeLessThanOrEqual(8);
  });
});

const ROUTING = join(
  import.meta.dir,
  "../../../../../specs/fixtures/model-routing/v0/valid/active.json",
);

/** The real gateway behind the real Dispatch; only the dial to the provider is replaced. */
async function real(dialRemote: Dial, over: Json = {}) {
  const store = await tempStore();
  const egress = new Egress({
    store,
    routingFile: ROUTING,
    providers: new Map([["example-cloud", { url: "https://api.example.com/v1" }]]),
    mcpServers: new Map(),
    secret: () => undefined,
    now: () => 0,
    dialRemote,
  });
  const n = await setup({ egress }, { store });
  n.agent("day_planner", undefined, over);
  const rows = () => store.all("SELECT * FROM egress_log ORDER BY seq");
  return { n, rows };
}

describe("model calls through the gateway", () => {
  test("C-03 a streamed answer reaches agentd and is logged complete", async () => {
    const provider = answer();
    provider.write("data: synthetic\n\n");
    provider.end();
    const { n, rows } = await real(async () => provider.response);
    const { wire, runId, handle } = await n.running();
    const { id } = post(wire, handle);
    const got = await until(wire, id);
    expect([got.pieces.join(""), got.results]).toEqual(["data: synthetic\n\n", [answered(200)]]);
    expect(rows()).toEqual([
      expect.objectContaining({ run_id: runId, route: "llm", outcome: "complete", status: 200 }),
    ]);
  });

  test("C-04 a run marked above the clearance gets 403, and nothing is dialled", async () => {
    let dialled = 0;
    const { n, rows } = await real(async () => {
      dialled++;
      return new Response("synthetic");
    });
    const { wire, handle } = await n.running({}, { briefClass: "local_only" });
    const { id } = post(wire, handle);
    expect((await until(wire, id)).results).toEqual([answered(403)]);
    expect(dialled).toBe(0);
    expect(rows()).toHaveLength(0);
  });

  test("C-04 a user-written agent with a shareable brief gets 403, and nothing is dialled", async () => {
    let dialled = 0;
    const { n, rows } = await real(
      async () => {
        dialled++;
        return new Response("synthetic");
      },
      { author: "user" },
    );
    const { wire, handle } = await n.running();
    const { id } = post(wire, handle);
    expect((await until(wire, id)).results).toEqual([answered(403)]);
    expect(dialled).toBe(0);
    expect(rows()).toHaveLength(0);
  });

  test.each<["inherit" | "local" | "large", string, number]>([
    ["inherit", "small", 200],
    ["inherit", "large", 403],
    ["large", "small", 200],
    ["local", "small", 403],
  ])("C-04 the summary of a run on tier %s sent to tier %s gets %i", async (tier, to, status) => {
    const { n, rows } = await real(async () => new Response("data: synthetic\n\n"));
    const { wire, handle, runId } = await n.running({}, { tier });
    const call = { handle, call_id: newId(), ...CHAT, job: "compaction", tier: to };
    const id = wire.post("model.call", call);
    expect((await until(wire, id)).results).toEqual([answered(status)]);
    expect(rows()).toHaveLength(status === 200 ? 1 : 0);
    // It is a call like any other, so it uses a turn of the run.
    expect(n.dispatch.record(runId)?.turns ?? 0).toBe(status === 200 ? 1 : 0);
  });

  test("C-04 a summary goes out with nothing that the run's own job may not take", async () => {
    const routing = structuredClone(RUN.routing) as ModelRouting;
    routing.jobs.compaction = { tier: "inherit", fallback: ["queue"], source: "plan" };
    // The tier would take more than the job.
    (routing.jobs.main_agent as { maxDataClass: string }).maxDataClass = "shareable";
    const calls: (string | undefined)[] = [];
    const egress = {
      routing,
      llm: async (sent: Request, child: ChildRuns) => {
        calls.push(child.run(sent.headers.get("x-hn-run") ?? "")?.tier);
        return new Response(null, { status: 503 });
      },
    };
    const strict = await setup({ egress });
    for (const briefClass of ["shareable", "pseudonymizable"] as const) {
      const { wire, handle } = await strict.running({}, { briefClass, tier: "inherit" });
      const call = { handle, call_id: newId(), ...CHAT, job: "compaction" };
      await until(wire, wire.post("model.call", call));
    }
    expect(calls).toEqual(["small", undefined]);
  });

  test.each([
    ["shareable", 200],
    ["local_only", 403],
  ])(
    "C-04 a user-written agent whose prompt is %s gets %d from a cloud model",
    async (promptClass, status) => {
      const body = { prompt: "You shorten synthetic texts.", promptClass };
      const { n, rows } = await real(async () => new Response("synthetic"), {
        author: "user",
        body,
      });
      const { wire, handle } = await n.running();
      const { id } = post(wire, handle);
      expect((await until(wire, id)).results).toEqual([answered(status)]);
      expect(rows()).toHaveLength(status === 200 ? 1 : 0);
    },
  );

  test("C-03 a stopped call is logged cancelled", async () => {
    const provider = answer();
    provider.write("one");
    const { n, rows } = await real(async () => provider.response);
    const { wire, handle } = await n.running();
    const call = post(wire, handle);
    expect(await nextPiece(wire)).toBe("one");
    cancel(wire, handle, call.call_id);
    expect((await until(wire, call.id)).results).toEqual([answered(499)]);
    await provider.cancelled;
    expect(rows()[0]).toMatchObject({ outcome: "cancelled", status: 200 });
  });
});
