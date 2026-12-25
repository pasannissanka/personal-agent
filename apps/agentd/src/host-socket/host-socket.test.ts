import { duplexPair } from "node:stream";
import { IpcAgentEvent, IpcAgentRequest, IpcHostRequest } from "@hn/spec-schema";
import { FakeHost, type Frame, ipcCassettes, readFixtureJson } from "@hn/testkit";
import { describe, expect, it, vi } from "vitest";
import { FrameReader } from "./frames";
import { HostConnection, type HostHandlers, HostSocketError, MAX_FRAME_BYTES } from "./index";

const handle = "rh_test-handle-0000000000001";
const fixture = readFixtureJson<{ params: Frame }>("ipc-host-request/v2/valid/run-start.json");
const { handle: _, brief: __, brief_trusted: ___, ...run } = fixture.params;
const rpc = (rest: Frame) => ({ jsonrpc: "2.0", ...rest });
const start = (id: number, brief = "Synthetic brief.") =>
  rpc({ id, method: "run.start", params: { handle, ...run, brief, brief_trusted: true } });
const cancel = (id: unknown, reason = "user") =>
  rpc({ id, method: "run.cancel", params: { handle, reason } });
const ack = (id: unknown) => rpc({ id, result: { status: "ack" } });
const line = (frame: unknown) => `${JSON.stringify(frame)}\n`;
const call = {
  handle,
  call_id: "01JD0000000000000000000004",
  tool: "query",
  args: { title: "Synthetic note" },
};

const rpcError = (code: number) => ({
  error: { code, hn_code: code === -32601 ? "IPC_UNKNOWN_METHOD" : "IPC_INTERNAL" },
});

/** agentd's connection with the test as the host. `next()` is the next frame that agentd sent. */
function link(handlers: Partial<HostHandlers> = {}, maxFrameBytes?: number) {
  const [host, agent] = duplexPair();
  const request = vi.fn(handlers.request);
  const event = vi.fn(handlers.event);
  const connection = new HostConnection(agent, { request, event }, maxFrameBytes);
  const got: Frame[] = [];
  const waiting: ((frame: Frame) => void)[] = [];
  let text = "";
  host.setEncoding("utf8");
  host.on("data", (chunk: string) => {
    const lines = (text + chunk).split("\n");
    text = lines.pop() ?? "";
    for (const one of lines) {
      const frame = JSON.parse(one) as Frame;
      const resolve = waiting.shift();
      if (resolve) resolve(frame);
      else got.push(frame);
    }
  });
  const next = () =>
    new Promise<Frame>((resolve) => {
      const frame = got.shift();
      if (frame) resolve(frame);
      else waiting.push(resolve);
    });
  const send = (data: string | Buffer) => void host.write(data);
  return { host, agent, connection, request, event, next, send };
}

describe("frames", () => {
  it("are read whole and in order, however the bytes are cut", async () => {
    const { send, request, next } = link();
    const frames = [start(1, "Zoë 試験 🧪"), cancel(2), cancel(3)];
    const bytes = Buffer.from(frames.map(line).join(""));
    const emoji = bytes.indexOf(Buffer.from("🧪"));
    send(bytes.subarray(0, 5));
    send(bytes.subarray(5, emoji + 2));
    send(bytes.subarray(emoji + 2));
    for (const id of [1, 2, 3]) expect(await next()).toEqual(ack(id));
    expect(request.mock.calls.map(([frame]) => frame)).toEqual(frames);
  });

  /** Room for 300 bytes of brief. */
  const max = Buffer.byteLength(JSON.stringify(start(1, ""))) + 300;
  /** A frame of exactly `bytes` bytes without its newline, mostly two-byte characters. */
  const sized = (bytes: number) => {
    const room = bytes - Buffer.byteLength(JSON.stringify(start(1, "")));
    return JSON.stringify(start(1, "é".repeat(Math.floor(room / 2)) + "a".repeat(room % 2)));
  };

  it("of exactly the byte limit pass, each counted by itself", async () => {
    const { send, next } = link({}, max);
    send(`${sized(max)}\n${sized(max)}\n`);
    expect(await next()).toEqual(ack(1));
    expect(await next()).toEqual(ack(1));
  });

  it.each([
    ["one byte over", `${sized(max + 1)}\n`],
    ["over in bytes although not in characters", `${sized(max + 40)}\n`],
    ["never ending", "a".repeat(max + 1)],
  ])("%s end the connection before they are parsed", async (_what, data) => {
    const { send, connection, request } = link({}, max);
    send(data);
    expect(await connection.closed).toBe("host.frame_too_long");
    expect(request).not.toHaveBeenCalled();
  });

  it("do not keep the buffers that their bytes came in", () => {
    const reader = new FrameReader(1024);
    const buffer = Buffer.alloc(1);
    const frames: unknown[] = [];
    // One buffer for all bytes: a kept view of it would change with the next byte.
    for (const byte of Buffer.from('["synthetic"]\n')) {
      buffer[0] = byte;
      frames.push(...reader.read(buffer));
    }
    expect(frames).toEqual([["synthetic"]]);
  });

  it("may be as large as the largest run.resume that the specs allow", () => {
    const largest = rpc({
      id: 1,
      method: "run.resume",
      params: {
        handle,
        ...run,
        instructions: "\u0001".repeat(65_536),
        approval_id: run.run_id,
        call_hash: `sha256:${"0".repeat(64)}`,
        decision: "approved",
        state: "\u0001".repeat(4_194_304),
      },
    });
    expect(IpcHostRequest.safeParse(largest).success).toBe(true);
    expect(Buffer.byteLength(JSON.stringify(largest))).toBeLessThanOrEqual(MAX_FRAME_BYTES);
  });
});

describe("the host's direction only (C-09)", () => {
  const toolCall = rpc({ id: 7, method: "tool.call", params: call });
  it.each<[string, Frame, number, string]>([
    ["an agent method", toolCall, -32601, "IPC_UNKNOWN_METHOD"],
    ["an unknown method", { ...cancel(7), method: "zz.unknown" }, -32601, "IPC_UNKNOWN_METHOD"],
    ["wrong params", cancel(7, "zz"), -32602, "IPC_INVALID_PARAMS"],
  ])("C-09 answers %s and stays open", async (_what, frame, code, hnCode) => {
    const { send, next, request } = link();
    send(line(frame));
    expect(await next()).toMatchObject({ id: 7, error: { code, hn_code: hnCode } });
    expect(request).not.toHaveBeenCalled();
    send(line(cancel(8)));
    expect(await next()).toEqual(ack(8));
  });

  const nonUtf8 = Buffer.from(line(start(1, "zz")));
  nonUtf8[nonUtf8.indexOf("zz")] = 0xff;
  const expired = rpc({ method: "run.expired", params: { handle } });
  const usage = rpc({ method: "run.usage", params: { handle, input_tokens: 1, output_tokens: 1 } });
  const deep = `${"[".repeat(100_000)}${"]".repeat(100_000)}\n`;
  const canary = "zz-synthetic-canary";

  it.each<[string, (openId: number) => string | Buffer]>([
    ["not JSON", () => `{${canary}\n`],
    ["not UTF-8", () => nonUtf8],
    ["an array", () => "[1]\n"],
    ["null", () => "null\n"],
    ["run.expired with wrong params", () => line(expired)],
    ["an agent event", () => line(usage)],
    ["an answer to an id that is not open", (id) => line(ack(id + 100))],
    ["an answer with a bad shape", (id) => line(rpc({ id, result: { status: canary } }))],
    ["an acknowledged tool call", (id) => line(ack(id))],
    [
      "an answered tool call",
      (id) => line(rpc({ id, result: { status: "answered", http_status: 200 } })),
    ],
    ["a request with a text id", () => line(cancel(canary))],
    ["a request with a negative id", () => line(cancel(-1))],
    ["deeply nested JSON", () => deep],
  ])("ends with host.bad_frame on %s, without its text (C-26)", async (_what, data) => {
    const { send, next, connection, request, event } = link();
    const open = connection.call("tool.call", call).catch((error: unknown) => error);
    send(data((await next()).id as number));
    expect(await connection.closed).toBe("host.bad_frame");
    const error = (await open) as HostSocketError;
    expect(error).toBeInstanceOf(HostSocketError);
    expect(error.message).toBe(error.code);
    expect(error.cause).toBeUndefined();
    expect(request).not.toHaveBeenCalled();
    expect(event).not.toHaveBeenCalled();
  });
});

it("ends with host.bad_frame when the host gives content for a run.pause (C-09)", async () => {
  const { send, next, connection } = link();
  const open = connection.call("run.pause", { handle, state: "synthetic" });
  const failed = expect(open).rejects.toBeInstanceOf(HostSocketError);
  const result = { status: "ok", content: "synthetic", taint: "shareable" };
  send(line(rpc({ id: (await next()).id, result })));
  expect(await connection.closed).toBe("host.bad_frame");
  await failed;
});

it("ends with host.handler_failed when an event handler throws", async () => {
  const { send, connection } = link({
    event: () => {
      throw new Error("zz-synthetic-canary");
    },
  });
  send(line(rpc({ method: "run.expired", params: { handle, run_id: run.run_id } })));
  expect(await connection.closed).toBe("host.handler_failed");
});

describe("handlers", () => {
  it.each<[string, Error | undefined, object]>([
    ["return", undefined, { result: { status: "ack" } }],
    ["do not know the method", new HostSocketError("host.unknown_method"), rpcError(-32601)],
    ["fail otherwise", new HostSocketError("host.closed"), rpcError(-32603)],
    ["throw anything", new Error("zz-synthetic-canary"), rpcError(-32603)],
  ])(
    "that %s decide the answer, never with the error's text (C-26)",
    async (_what, thrown, answer) => {
      const { send, next, event } = link({
        request: () => {
          if (thrown) throw thrown;
        },
      });
      const expired = rpc({ method: "run.expired", params: { handle, run_id: run.run_id } });
      send(line(expired) + line(cancel(3)));
      const reply = await next();
      expect(reply).toMatchObject({ id: 3, ...answer });
      expect(JSON.stringify(reply)).not.toContain("canary");
      expect(event.mock.calls).toEqual([[expired]]);
    },
  );
});

describe("calls and the end", () => {
  it("resolves each call with the result of its own id", async () => {
    const { send, next, connection } = link();
    const first = connection.call("tool.call", call);
    const second = connection.call("run.pause", { handle, state: "synthetic" });
    const sent = [await next(), await next()];
    for (const frame of sent) expect(IpcAgentRequest.safeParse(frame).success).toBe(true);
    const ok = { status: "ok", content: { created: true }, taint: "local_only" };
    send(line(ack(sent[1]?.id)) + line(rpc({ id: sent[0]?.id, result: ok })));
    expect(await first).toEqual(ok);
    expect(await second).toEqual({ status: "ack" });
    connection.notify("run.usage", { handle, input_tokens: 2, output_tokens: 3 });
    expect(IpcAgentEvent.safeParse(await next()).success).toBe(true);
  });

  it("rejects a call that the host answers with a protocol error", async () => {
    const { send, next, connection } = link();
    const result = connection.call("tool.call", call);
    const failed = expect(result).rejects.toMatchObject({ code: "host.protocol_error" });
    const error = { code: -32603, message: "Internal error" };
    send(line(rpc({ id: (await next()).id, error })));
    await failed;
  });

  it.each<[string, (ends: ReturnType<typeof link>) => void]>([
    ["the host ends the socket", ({ host }) => void host.end()],
    ["the stream breaks", ({ agent }) => void agent.destroy(new Error("zz-synthetic-canary"))],
    ["agentd closes", ({ connection }) => connection.close()],
  ])("rejects open and later calls with host.closed when %s", async (_what, end) => {
    const ends = link();
    const open = ends.connection.call("tool.call", call);
    const failed = expect(open).rejects.toMatchObject({ code: "host.closed" });
    await ends.next();
    end(ends);
    await failed;
    expect(await ends.connection.closed).toBe("host.closed");
    await expect(ends.connection.call("tool.call", call)).rejects.toMatchObject({
      code: "host.closed",
    });
  });
});

const CHAT = "http://hn-host/llm/v1/chat/completions";
const BODY = '{"messages":[]}';
const HEADERS = { "x-hn-run": handle, "x-hn-job": "main_agent", "x-hn-tier": "small" };
/** Not `async`: a `modelFetch` that is missing must throw here, not look like a refused call. */
const chat = (connection: HostConnection, init: RequestInit = {}) => {
  const { modelFetch } = connection;
  return modelFetch(CHAT, { method: "POST", headers: HEADERS, body: BODY, ...init });
};
const chunk = (call_id: string, data: string) =>
  rpc({ method: "model.chunk", params: { handle, call_id, data } });
const answered = (id: unknown, http_status: number) =>
  rpc({ id, result: { status: "answered", http_status } });

/** One call that has reached the host. */
async function calling(init: RequestInit = {}, ends = link()) {
  const response = chat(ends.connection, init);
  // Seen by the test that expects it; no unhandled rejection meanwhile.
  response.catch(() => {});
  const frame = await ends.next();
  const { call_id } = frame.params as { call_id: string };
  const sendFrames = (...frames: Frame[]) => ends.send(frames.map(line).join(""));
  return { ...ends, response, frame, id: frame.id as number, call_id, sendFrames };
}
/** The next frame from agentd is this marker, so nothing else was sent before it. */
async function nothingSent({ connection, next }: ReturnType<typeof link>) {
  connection.notify("run.usage", { handle, input_tokens: 1, output_tokens: 1 });
  expect((await next()).method).toBe("run.usage");
}
/** The host's frames were taken, and the connection still answers. */
async function stillOpen({ send, next }: ReturnType<typeof link>) {
  send(line(cancel(99)));
  expect(await next()).toEqual(ack(99));
}
const read = async (reader: { read(): Promise<{ value?: unknown }> }) =>
  new TextDecoder().decode((await reader.read()).value as Uint8Array);
const reading = async (response: Promise<Response>) => {
  const { body } = await response;
  if (!body) throw new Error("no body");
  return body.getReader();
};

describe("modelFetch", () => {
  it("C-21 sends one model.call with the three headers and the body, and nothing else", async () => {
    const headers = {
      ...HEADERS,
      authorization: "Bearer synthetic",
      "openai-organization": "org-test",
    };
    const call = await calling({ headers });
    expect(IpcAgentRequest.safeParse(call.frame).success).toBe(true);
    expect(call.frame.method).toBe("model.call");
    expect(call.frame.params).toEqual({
      handle,
      call_id: expect.stringMatching(/^[0-9A-HJKMNP-TV-Z]{26}$/),
      job: "main_agent",
      tier: "small",
      body: BODY,
    });
    await nothingSent(call);
  });

  it("gives each call its own call_id and keeps their pieces apart", async () => {
    const first = await calling();
    const second = await calling({}, first);
    expect(second.call_id).not.toBe(first.call_id);
    first.sendFrames(
      chunk(second.call_id, "two"),
      chunk("01JD0000000000000000000099", "nobody's"),
      chunk(first.call_id, "one"),
      chunk(second.call_id, " more"),
      answered(second.id, 200),
      answered(first.id, 200),
    );
    expect(await (await first.response).text()).toBe("one");
    expect(await (await second.response).text()).toBe("two more");
    expect(first.event).not.toHaveBeenCalled();
    await stillOpen(first);
  });

  it.each([
    ["another path", "http://hn-host/llm/v1/embeddings", BODY, 404],
    ["a body that is too large", CHAT, " ".repeat(4_194_305), 413],
  ])("answers %s by itself and sends nothing", async (_, url, body, status) => {
    const ends = link();
    const { modelFetch } = ends.connection;
    expect((await modelFetch(url, { method: "POST", headers: HEADERS, body })).status).toBe(status);
    await nothingSent(ends);
  });

  it("C-29 streams the pieces as UTF-8 in a 200 response", async () => {
    const call = await calling();
    call.sendFrames(chunk(call.call_id, "Zoë "));
    const response = await call.response;
    expect(response.status).toBe(200);
    const reader = await reading(call.response);
    expect(await read(reader)).toBe("Zoë ");
    call.sendFrames(chunk(call.call_id, "試験 🧪"), answered(call.id, 200));
    expect(await read(reader)).toBe("試験 🧪");
    expect((await reader.read()).done).toBe(true);
  });

  it.each([200, 201, 204, 403, 499, 502, 599])(
    "answered %i before any piece is that status with no content",
    async (status) => {
      const call = await calling();
      call.sendFrames(answered(call.id, status));
      const response = await call.response;
      expect(response.status).toBe(status);
      expect(await response.text()).toBe("");
      await stillOpen(call);
    },
  );

  it("turns denied into a 403", async () => {
    const call = await calling();
    call.sendFrames(rpc({ id: call.id, result: { status: "denied", code: "handle_expired" } }));
    expect((await call.response).status).toBe(403);
  });

  it.each([499, 502])("errors a body that began when %i follows", async (status) => {
    const call = await calling();
    call.sendFrames(chunk(call.call_id, "Hel"), answered(call.id, status));
    const text = (await call.response).text();
    await expect(text).rejects.toMatchObject({ code: "host.answer_cut" });
    await stillOpen(call);
  });

  const protocolError = (id: number) =>
    rpc({ id, error: { code: -32603, message: "Internal error" } });
  it.each<[string, string, (call: Awaited<ReturnType<typeof calling>>) => void]>([
    ["a protocol error", "host.protocol_error", (c) => c.sendFrames(protocolError(c.id))],
    ["a closed socket", "host.closed", (c) => void c.host.end()],
  ])("rejects on %s, or errors the body that began", async (_, code, fail) => {
    const before = await calling();
    fail(before);
    await expect(before.response).rejects.toMatchObject({ code });
    const after = await calling();
    after.sendFrames(chunk(after.call_id, "Hel"));
    const reader = await reading(after.response);
    expect(await read(reader)).toBe("Hel");
    const rest = expect(reader.read()).rejects.toBeInstanceOf(HostSocketError);
    fail(after);
    await rest;
  });

  it("rejects on a connection that has ended", async () => {
    const { connection } = link();
    connection.close();
    await expect(chat(connection)).rejects.toMatchObject({ code: "host.closed" });
  });

  const reason = new Error("synthetic stop");
  const stop = (call: Awaited<ReturnType<typeof calling>>) => ({
    jsonrpc: "2.0",
    method: "model.cancel",
    params: { handle, call_id: call.call_id },
  });

  it("sends nothing when the signal has aborted already", async () => {
    const ends = link();
    await expect(chat(ends.connection, { signal: AbortSignal.abort(reason) })).rejects.toBe(reason);
    await nothingSent(ends);
  });

  it("rejects at once when aborted while waiting, and sends model.cancel once", async () => {
    const abort = new AbortController();
    const call = await calling({ signal: abort.signal });
    abort.abort(reason);
    await expect(call.response).rejects.toBe(reason);
    expect(await call.next()).toEqual(stop(call));
    abort.abort();
    await nothingSent(call);
    call.sendFrames(chunk(call.call_id, "late"), answered(call.id, 499));
    await stillOpen(call);
  });

  it.each(["the signal aborts", "the reader cancels"])(
    "sends model.cancel once when %s during the answer",
    async (how) => {
      const abort = new AbortController();
      const call = await calling({ signal: abort.signal });
      call.sendFrames(chunk(call.call_id, "Hel"));
      const reader = await reading(call.response);
      expect(await read(reader)).toBe("Hel");
      if (how === "the reader cancels") await reader.cancel();
      else {
        const rest = expect(reader.read()).rejects.toBeDefined();
        abort.abort(reason);
        await rest;
      }
      expect(await call.next()).toEqual(stop(call));
      abort.abort(reason);
      call.sendFrames(chunk(call.call_id, "late"), answered(call.id, 499));
      await stillOpen(call);
      await nothingSent(call);
    },
  );

  it("sends nothing on an abort after the answer has ended", async () => {
    const abort = new AbortController();
    const call = await calling({ signal: abort.signal });
    call.sendFrames(chunk(call.call_id, "Hello"), answered(call.id, 200));
    expect(await (await call.response).text()).toBe("Hello");
    abort.abort();
    await nothingSent(call);
  });

  it.each<[string, object]>([
    ["an acknowledged", { status: "ack" }],
    ["a tool result for a", { status: "ok", content: "synthetic", taint: "shareable" }],
  ])("C-09 ends with host.bad_frame on %s model call", async (_, result) => {
    const call = await calling();
    call.sendFrames(rpc({ id: call.id, result }));
    expect(await call.connection.closed).toBe("host.bad_frame");
    await expect(call.response).rejects.toBeInstanceOf(HostSocketError);
  });
});

describe("model calls against FakeHost", () => {
  it.each(["model-stream.json", "model-refused.json", "model-stopped.json"])(
    "follows %s",
    async (file) => {
      const cassette = ipcCassettes()[file];
      if (!cassette) throw new Error(`no cassette ${file}`);
      const frames = cassette.frames.map((f) => f.frame as Frame);
      const sent = (method: string) => frames.find((f) => f.method === method)?.params as Frame;
      const pieces = frames.flatMap((f) =>
        f.method === "model.chunk" ? [(f.params as Frame).data as string] : [],
      );
      const done = Promise.withResolvers<void>();
      const script = async () => {
        const { handle: run, job, tier, body } = sent("model.call") as Record<string, string>;
        const headers = { "x-hn-run": run, "x-hn-job": job, "x-hn-tier": tier } as Frame as Record<
          string,
          string
        >;
        const { modelFetch } = ends.connection;
        const response = await modelFetch(CHAT, { method: "POST", headers, body });
        if (file === "model-stopped.json") {
          const reader = await reading(Promise.resolve(response));
          expect(await read(reader)).toBe(pieces[0]);
          await reader.cancel();
        } else {
          expect(response.status).toBe(file === "model-refused.json" ? 403 : 200);
          expect(await response.text()).toBe(pieces.join(""));
        }
        await ends.connection.call("run.finish", sent("run.finish") as never);
      };
      const ends = link({
        request: () => void setImmediate(() => script().then(done.resolve, done.reject)),
      });
      const fake = new FakeHost(cassette, (frame) => ends.send(line(frame)));
      const receive = async () => {
        for (;;) fake.receive(await ends.next());
      };
      void receive().catch(done.reject);
      fake.start();
      await done.promise;
      fake.finish();
    },
  );
});

describe("against FakeHost", () => {
  it.each(["tool-call.json", "tool-failed.json", "unknown-method.json"])(
    "follows %s",
    async (f) => {
      const cassette = ipcCassettes()[f];
      if (!cassette) throw new Error(`no cassette ${f}`);
      const cancels = cassette.frames.some(({ frame }) => frame.method === "run.cancel");
      let done = () => {};
      const finished = new Promise<void>((resolve) => {
        done = resolve;
      });
      // The agent's side of the recording: its requests and events, in order.
      const script = async () => {
        for (const { from, frame } of cassette.frames) {
          if (from !== "agent" || typeof frame.method !== "string") continue;
          const method = frame.method as "tool.call";
          if (frame.id === undefined)
            ends.connection.notify(method as "run.usage", frame.params as never);
          else await ends.connection.call(method, frame.params as never);
        }
        done();
      };
      const ends = link({
        request: ({ method }) => {
          if (cancels && method === "run.start") return;
          setImmediate(script);
          if (method === "run.cancel") throw new HostSocketError("host.unknown_method");
        },
      });
      const fake = new FakeHost(cassette, (frame) => ends.send(line(frame)));
      const receive = async () => {
        for (;;) fake.receive(await ends.next());
      };
      void receive().catch(() => done());
      fake.start();
      await finished;
      fake.finish();
    },
  );
});
