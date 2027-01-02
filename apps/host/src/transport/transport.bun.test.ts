// hostd's endpoint for local clients (ADR-0046): real sockets in temporary data directories, no network.
import { afterEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import type { Server, Socket } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createLogger } from "@hn/log";
import { LOCAL_VERSION } from "@hn/spec-schema";
import { compileProbe, createRng, FakeClock, readFixtureJson, runProgram, ulid } from "@hn/testkit";
import { validate } from "@hn/validate";
import {
  connectLocal,
  type LocalCall,
  type LocalHandler,
  type LocalPeer,
  listenLocal,
  type Notice,
} from "./index";
import { isPipeName, newPipeName, VISIBLE_TO_CHILDREN } from "./places";
import { connectTo, listenAt } from "./socket";

const WIN = process.platform === "win32";
const ROOT = process.getuid?.() === 0;
const MAX = 1024 * 1024;
const CANARY = "zzcanaryqqqqqqqq";
const RUN = ulid(createRng("transport"), new FakeClock());
const HOST = { status: "host", host_version: "1.2.3", agents: { status: "ready" }, routing: null };
const ENDED = (text: string): Notice => ({
  method: "run.ended",
  params: { run_id: RUN, end: { outcome: "completed", text } },
});

const fixture = <T = { method: string; params: Record<string, unknown> }>(name: string) =>
  readFixtureJson<T>(`${name}.json`);
const connector = (name: string) => fixture(`local-request/v1/valid/connector-${name}`);
const LISTS = Object.fromEntries(
  (["approval", "question"] as const).map((kind) => {
    const name = `local-response/v1/valid/${kind}s-conversation`;
    type List = { result: { items: Record<string, unknown>[] } };
    const { result } = fixture<List>(name);
    const [item] = result.items;
    // One with the field and one without.
    const { conversation_id: _, ...bare } = item ?? {};
    return [`${kind}.list`, { ...result, items: [item, bare] }];
  }),
);

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const clean of cleanups.splice(0).reverse()) await clean();
});

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
const within = <T>(ms: number, what: Promise<T>): Promise<T> =>
  Promise.race([
    what,
    sleep(ms).then(() => Promise.reject(new Error(`not done after ${ms} ms`))),
  ]) as Promise<T>;
async function until(done: () => boolean) {
  for (let i = 0; !done(); i++) {
    if (i > 300) throw new Error("condition never held");
    await sleep(10);
  }
}
function tempDir(parent = tmpdir()): string {
  const dir = fs.mkdtempSync(join(parent, "hn-ipc-"));
  cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
const sock = (dir: string) => join(dir, "local", "hostd.sock");
const keyFile = (dir: string) => join(dir, "local", "key");
const readKey = (dir: string) => fs.readFileSync(keyFile(dir), "utf8").trim();
const mode = (path: string) => fs.statSync(path).mode & 0o777;
/** Where a raw client connects. On Windows `local/pipe` holds the pipe's name, with or without its prefix. */
function address(dir: string): string {
  if (!WIN) return sock(dir);
  const name = fs.readFileSync(join(dir, "local", "pipe"), "utf8").trim();
  return name.startsWith("\\\\") ? name : `\\\\.\\pipe\\${name}`;
}

/** A listening endpoint. `status` answers, `ask` starts a run, `approval.list` never ends, two methods misbehave. */
async function start(dataDir = tempDir(), host: object = HOST, started: object = {}) {
  const lines: string[] = [];
  const calls: LocalCall[] = [];
  const peers: LocalPeer[] = [];
  const log = createLogger({ sink: (l) => void lines.push(l), now: () => 0, level: "debug" });
  const handle: LocalHandler = async (call, peer) => {
    calls.push(call);
    peers.push(peer);
    if (call.method.startsWith("connector."))
      throw new Error(`handler broke: ${JSON.stringify(call.params)}`);
    const list = (started as { lists?: typeof LISTS }).lists?.[call.method];
    if (list) return { result: list as never };
    if (call.method === "approval.list") return new Promise<never>(() => {});
    if (call.method === "stop") throw new Error(`handler broke: ${CANARY} ${dataDir}`);
    if (call.method === "setup.apply") throw new Error(`handler broke: ${call.params.key}`);
    if (call.method === "memory.list") return { result: { status: "bogus" } as never };
    if (call.method === "ask")
      return {
        result: { status: "started", run_id: RUN, ...started },
        after: () => peer.send(ENDED("Noted.")),
      };
    return { result: { ...host } as never };
  };
  const endpoint = await listenLocal({ dataDir, hostVersion: "1.2.3", log, handle });
  cleanups.push(() => endpoint.close());
  return { dataDir, endpoint, lines, calls, peers };
}
async function client(dataDir: string) {
  const events: Notice[] = [];
  const connection = await connectLocal({ dataDir, onEvent: (n) => void events.push(n) });
  cleanups.push(() => connection.close());
  return { connection, events };
}

const frame = (id: number, method: string, params: object = {}) =>
  `${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`;
const hello = (major: number = LOCAL_VERSION.major, minor: number = LOCAL_VERSION.minor) =>
  frame(0, "hello", { version: { major, minor } });
/** A client that speaks bytes. */
async function raw(dataDir: string) {
  const socket = await connectTo(address(dataDir));
  cleanups.push(() => socket.destroy());
  const chunks: Buffer[] = [];
  socket.on("data", (chunk: Buffer) => void chunks.push(chunk));
  socket.on("error", () => {}); // hostd may hang up while we still write
  const closed = new Promise<void>((done) => socket.once("close", () => done()));
  const bytes = () => Buffer.concat(chunks);
  const got = () =>
    bytes()
      .toString()
      .split("\n")
      .slice(0, -1)
      .map((l) => JSON.parse(l));
  return { socket, closed, bytes, got, send: (data: string | Buffer) => socket.write(data) };
}
async function greeted(dataDir: string) {
  const it = await raw(dataDir);
  it.send(hello());
  await until(() => it.got().length === 1);
  return it;
}
const stillServes = async (c: Awaited<ReturnType<typeof client>>) =>
  expect(await within(2000, c.connection.request("status", {}))).toEqual(HOST as never);

describe("a client", () => {
  test("says hello, asks and gets the result, then the run's events; the endpoint is private", async () => {
    const node = await start();
    const me = await client(node.dataDir);
    expect(me.connection.hostVersion).toBe("1.2.3");
    await stillServes(me);
    expect(node.calls.map((c) => c.method)).toEqual(["status"]);
    expect(await me.connection.request("ask", { text: "hi", typed: true })).toEqual({
      status: "started",
      run_id: RUN,
    });
    await until(() => me.events.length === 1);
    expect(me.events[0]).toMatchObject(ENDED("Noted."));
    // On the wire the result is first, so that the client knows the run its events are about.
    const wire = await greeted(node.dataDir);
    wire.send(frame(1, "ask", { text: "hi", typed: true }));
    await until(() => wire.got().length === 3);
    expect(wire.got()[0].result).toMatchObject({ status: "welcome", key: readKey(node.dataDir) });
    expect([wire.got()[1].id, wire.got()[2].method]).toEqual([1, "run.ended"]);
    if (WIN) return;
    expect(mode(join(node.dataDir, "local"))).toBe(0o700);
    expect([mode(sock(node.dataDir)), mode(keyFile(node.dataDir))]).toEqual([0o600, 0o600]);
  });

  const notUtf8 = Buffer.from([0x7b, 0xff, 0xfe, 0x7d, 0x0a]);
  const long = `${"x".repeat(MAX + 2)}\n`;
  test.each([
    ["not JSON", "IPC_PARSE_ERROR", `{${CANARY}\n`],
    ["not UTF-8", "IPC_PARSE_ERROR", notUtf8],
    ["schema-invalid", "IPC_INVALID_REQUEST", frame(1, "status", { extra: 1 })],
    ["an unknown method", "IPC_INVALID_REQUEST", frame(1, "tool.call")],
    ["a second hello", "IPC_INVALID_REQUEST", hello()],
    ["a line over 1 MiB", "IPC_INVALID_REQUEST", long],
    ["1 MiB without a newline, in pieces", "IPC_INVALID_REQUEST", "x".repeat(MAX + 1024)],
    ["an id that is still open", "IPC_INVALID_REQUEST", frame(5, "approval.list").repeat(2)],
  ])("C-09 %s closes that connection only", async (name, code, data) => {
    const node = await start();
    const other = await client(node.dataDir);
    const bad = await greeted(node.dataDir);
    const bytes = Buffer.from(data);
    for (let at = 0; at < bytes.length; at += 65536) bad.send(bytes.subarray(at, at + 65536));
    await within(3000, bad.closed);
    const [, error, ...rest] = bad.got();
    expect(error?.error?.hn_code).toBe(code);
    expect(validate("ipc-error", error).ok).toBe(true);
    expect(rest).toEqual([]);
    await stillServes(other);
    // Only the first of the two with one id reached the handler.
    const reached = name === "an id that is still open" ? ["approval.list"] : [];
    expect(node.calls.map((c) => c.method)).toEqual([...reached, "status"] as never);
  });

  test("a message just under 1 MiB is read", async () => {
    const node = await start();
    const it = await greeted(node.dataDir);
    it.send(`${frame(1, "status").trimEnd()}${" ".repeat(MAX - 1000)}\n`);
    await until(() => it.got().length === 2);
    expect(it.got()[1].result).toEqual(HOST);
  });

  test.each([
    ["not JSON", "nonsense\n"],
    ["not UTF-8", notUtf8],
    ["a request before hello", frame(0, "status")],
    ["a hello with an extra field", frame(0, "hello", { version: LOCAL_VERSION, extra: 1 })],
    ["a hello without a version", frame(0, "hello")],
    ["a line over 1 MiB", long],
  ])("C-09 before hello, %s gets not one byte back", async (_name, data) => {
    const node = await start();
    const it = await raw(node.dataDir);
    it.send(data);
    await within(3000, it.closed);
    expect(it.bytes().length).toBe(0);
    expect(node.calls).toEqual([]);
  });

  test("another major version is refused with ours; a higher minor one is welcome", async () => {
    const node = await start();
    const old = await raw(node.dataDir);
    old.send(hello(LOCAL_VERSION.major + 1));
    await within(3000, old.closed);
    expect(old.got().map((r) => r.result)).toEqual([
      { status: "unsupported_version", version: LOCAL_VERSION },
    ]);
    const newer = await raw(node.dataDir);
    newer.send(hello(LOCAL_VERSION.major, LOCAL_VERSION.minor + 7) + frame(1, "status"));
    await until(() => newer.got().length === 2);
    expect(newer.got()[0].result).toMatchObject({ status: "welcome", version: LOCAL_VERSION });
  });

  test("a client of version 1.0 gets no event and no field that is newer than it", async () => {
    const budget = {
      window: { limit_usd: 1, spent_usd: 0, resets_at: null },
      week: { limit_usd: 3, spent_usd: 0, resets_at: "2026-01-12T00:00:00Z" },
    };
    const asked: Notice = { method: "run.asked", params: { run_id: RUN, questions: [RUN] } };
    const node = await start(tempDir(), { ...HOST, budget });
    for (const [minor, result, methods] of [
      [0, HOST, ["run.ended"]],
      [1, { ...HOST, budget }, ["run.asked", "run.ended"]],
    ] as const) {
      const it = await raw(node.dataDir);
      it.send(hello(LOCAL_VERSION.major, minor) + frame(1, "status"));
      await until(() => it.got().length === 2);
      expect(it.got()[1].result).toEqual(result);
      for (const notice of [asked, ENDED("Noted.")]) node.peers.at(-1)?.send(notice);
      await until(() => it.got().length === 2 + methods.length);
      expect(
        it
          .got()
          .slice(2)
          .map((e) => e.method),
      ).toEqual([...methods]);
    }
  });

  test("a client is told of its question only what its version knows", async () => {
    const node = await start(tempDir(), HOST, { conversation_id: RUN, earlier_withheld: true });
    const plain = { status: "started", run_id: RUN };
    for (const [minor, result] of [
      [0, plain],
      [1, plain],
      [2, { ...plain, conversation_id: RUN }],
      [3, { ...plain, conversation_id: RUN, earlier_withheld: true }],
    ] as const) {
      const it = await raw(node.dataDir);
      it.send(hello(LOCAL_VERSION.major, minor) + frame(1, "ask", { text: "hi", typed: true }));
      await until(() => it.got().length === 3);
      expect({ minor, result: it.got()[1].result }).toEqual({ minor, result });
    }
  });

  test("only a client of 1.4 is told when the setup changed", async () => {
    const setup_changed_at = "2026-01-05T08:00:00Z";
    const node = await start(tempDir(), { ...HOST, setup_changed_at });
    for (const [minor, result] of [
      [3, HOST],
      [4, { ...HOST, setup_changed_at }],
    ] as const) {
      const it = await raw(node.dataDir);
      it.send(hello(LOCAL_VERSION.major, minor) + frame(1, "status"));
      await until(() => it.got().length === 2);
      expect({ minor, result: it.got()[1].result }).toEqual({ minor, result });
    }
  });

  test("only a client of 1.5 is told the conversation of an approval or a question", async () => {
    const node = await start(tempDir(), HOST, { lists: LISTS });
    for (const minor of [0, 4, 5]) {
      // A client of 1.0 has no question.list.
      const methods = minor === 0 ? ["approval.list"] : ["approval.list", "question.list"];
      const it = await raw(node.dataDir);
      it.send(hello(LOCAL_VERSION.major, minor) + methods.map((m, i) => frame(i + 1, m)).join(""));
      await until(() => it.got().length === 1 + methods.length);
      for (const [i, method] of methods.entries()) {
        const full = LISTS[method] as { items: Record<string, unknown>[] };
        const items = full.items.map(({ conversation_id, ...item }) =>
          minor === 5 && conversation_id ? { ...item, conversation_id } : item,
        );
        const answer = it.got().find((a) => a.id === i + 1);
        expect({ minor, answer: answer?.result }).toEqual({ minor, answer: { ...full, items } });
      }
    }
  });

  const ask = { text: "hi", typed: true };
  const SETUP = { local: { model: "synthetic-local", port: 8080 }, cloud: null };
  test.skipIf(WIN).each([
    [0, [["question.list", {}]]],
    [
      1,
      [
        ["conversation.list", {}],
        ["conversation.read", { conversation_id: RUN }],
        ["conversation.delete", { conversation_id: RUN }],
        ["ask", { ...ask, conversation_id: RUN }],
      ],
    ],
    [2, [["surface.read", { id: "today" }]]],
    [
      3,
      [
        ["setup.read", {}],
        ["setup.preview", { change: SETUP }],
        [
          "setup.apply",
          { change: SETUP, change_hash: `sha256:${"0".repeat(64)}`, key: "synthetic-key" },
        ],
      ],
    ],
    [
      4,
      ["list", "preview-stdio", "apply-add", "remove", "sign-in", "sign-in-wait"].map((name) => {
        const { method, params } = connector(name);
        return [method, params] as const;
      }),
    ],
  ] as const)(
    "a hostd of version 1.%i is not sent a newer request, and serves the others",
    async (minor, newer) => {
      const dataDir = tempDir();
      fs.mkdirSync(join(dataDir, "local"), { mode: 0o700 });
      const key = "A".repeat(43);
      fs.writeFileSync(keyFile(dataDir), key, { mode: 0o600 });
      const heard: string[] = [];
      const version = { major: LOCAL_VERSION.major, minor };
      const old = await listenAt(sock(dataDir), (socket: Socket) => {
        cleanups.push(() => socket.destroy());
        socket.on("error", () => {});
        socket.on("data", (chunk) => {
          for (const line of String(chunk).trim().split("\n")) {
            const { id, method } = JSON.parse(line);
            heard.push(method);
            const welcome = { status: "welcome", version, host_version: "1.0.0", key };
            const started = { status: "started", run_id: RUN };
            const result = method === "hello" ? welcome : method === "ask" ? started : HOST;
            socket.write(`${JSON.stringify({ jsonrpc: "2.0", id, result })}\n`);
          }
        });
      });
      cleanups.push(() => void old.close());
      const { connection } = await client(dataDir);
      for (const [method, params] of newer) {
        await expect(connection.request(method as "status", params as never)).rejects.toMatchObject(
          {
            code: "transport.old_host",
          },
        );
      }
      expect(await connection.request("status", {})).toEqual(HOST as never);
      expect(await connection.request("ask", ask)).toMatchObject({ status: "started" });
      expect(heard).toEqual(["hello", "status", "ask"]);
    },
  );

  test.each([
    ["a handler that rejects", "stop"],
    ["a result that breaks the spec", "memory.list"],
  ] as const)("%s is IPC_INTERNAL, and the connection goes on", async (_name, method) => {
    const node = await start();
    const it = await greeted(node.dataDir);
    it.send(frame(1, method) + frame(2, "status"));
    await until(() => it.got().length === 3);
    const answers = it.got().slice(1);
    expect(answers.find((a) => a.id === 1)?.error?.hn_code).toBe("IPC_INTERNAL");
    expect(answers.find((a) => a.id === 2)?.result).toEqual(HOST);
    const me = await client(node.dataDir);
    await expect(me.connection.request(method, {})).rejects.toMatchObject({
      code: "transport.refused",
    });
    await stillServes(me);
  });

  test("one that stops reading is dropped after a bounded amount, and only it", async () => {
    const node = await start();
    const other = await client(node.dataDir);
    const slow = await greeted(node.dataDir);
    slow.socket.pause();
    slow.send(frame(1, "status"));
    await until(() => node.peers.length === 1);
    const peer = node.peers[0] as LocalPeer;
    const notice = ENDED("x".repeat(8000));
    for (let i = 0; i < 4000; i++) peer.send(notice); // 32 MB
    await until(() => node.lines.some((line) => line.includes("local.too_slow")));
    slow.socket.resume();
    await within(3000, slow.closed);
    expect(slow.bytes().length).toBeLessThan(16 * MAX);
    expect(() => peer.send(notice)).not.toThrow();
    await stillServes(other);
  }, 15_000);

  test("one that reads and asks nothing itself stays, however much it gets", async () => {
    const node = await start();
    const me = await client(node.dataDir);
    await stillServes(me);
    const peer = node.peers[0] as LocalPeer;
    const notice = ENDED("x".repeat(8000));
    for (let sent = 0; sent < 1000; ) {
      for (let i = 0; i < 100; i++, sent++) peer.send(notice);
      await until(() => me.events.length === sent);
    }
    // 8 MB came. On Windows only these messages tell hostd that the client reads.
    expect(node.calls.length).toBeGreaterThan(5);
    expect(node.calls.every(({ method }) => method === "status")).toBe(true);
    await stillServes(me);
  }, 15_000);

  test("that is gone can still be sent to, to no effect", async () => {
    const node = await start();
    const gone = await client(node.dataDir);
    await stillServes(gone);
    gone.connection.close();
    await within(2000, gone.connection.closed);
    await sleep(50);
    expect(() => node.peers[0]?.send(ENDED("late"))).not.toThrow();
    await stillServes(await client(node.dataDir));
  });

  test("C-26 log canary never appears in output", async () => {
    const node = await start();
    const me = await client(node.dataDir);
    await me.connection.request("ask", { text: CANARY, typed: true });
    await expect(me.connection.request("stop", {})).rejects.toThrow();
    const bad = await greeted(node.dataDir);
    bad.send(`{"${CANARY}\n`);
    await within(3000, bad.closed);
    const logged = node.lines.join("\n");
    for (const secret of [CANARY, node.dataDir, readKey(node.dataDir)])
      expect(logged).not.toContain(secret);
  });

  test("C-21 a secret on its way in is in no answer and no log, also when refused", async () => {
    const node = await start();
    const change = { local: { model: "synthetic-local", port: 8080 }, cloud: null };
    const change_hash = `sha256:${"0".repeat(64)}`;
    const good = { change, change_hash, key: CANARY };
    const secrets = [{ env: "NOTES_TOKEN", value: CANARY }];
    const preview = { ...connector("preview-stdio").params, secrets };
    const apply = { ...connector("apply-add").params, secrets };
    const signIn = { ...connector("sign-in").params, client: { id: "synthetic", secret: CANARY } };
    for (const [method, params, count] of [
      ["setup.apply", good, 1],
      ["setup.apply", { ...good, stray: 1 }, 0],
      ["setup.apply", { ...good, key: { value: CANARY } }, 0],
      ["setup.preview", { change, key: CANARY }, 0],
      ["setup.preview", { change: { ...change, cloud: CANARY } }, 0],
      ["connector.preview", preview, 1],
      ["connector.preview", { ...preview, stray: 1 }, 0],
      ["connector.apply", apply, 1],
      ["connector.apply", { ...apply, secrets: [{ env: "lower", value: CANARY }] }, 0],
      ["connector.sign_in", signIn, 1],
      ["connector.sign_in", { ...signIn, client: { secret: CANARY } }, 0],
    ] as const) {
      const before = node.calls.length;
      const it = await greeted(node.dataDir);
      it.send(frame(1, method, params));
      await until(() => it.got().length === 2);
      expect(it.got()[1].error).toBeDefined();
      expect(JSON.stringify(it.got())).not.toContain(CANARY);
      expect(node.calls.length - before).toBe(count);
    }
    expect(node.lines.length).toBeGreaterThan(0);
    expect(node.lines.join("\n")).not.toContain(CANARY);
  });
});

describe("the endpoint's life", () => {
  test("stopListening removes socket and key; who is connected stays until close", async () => {
    const node = await start();
    const me = await client(node.dataDir);
    node.endpoint.stopListening();
    expect([fs.existsSync(sock(node.dataDir)), fs.existsSync(keyFile(node.dataDir))]).toEqual([
      false,
      false,
    ]);
    await expect(connectLocal({ dataDir: node.dataDir })).rejects.toMatchObject({
      code: "transport.not_running",
    });
    await stillServes(me);
    await within(3000, node.endpoint.close());
    await within(2000, me.connection.closed);
    await expect(me.connection.request("status", {})).rejects.toMatchObject({
      code: "transport.closed",
    });
  });

  test("close() ends even with a client that does not read", async () => {
    const node = await start();
    const slow = await greeted(node.dataDir);
    slow.socket.pause();
    slow.send(frame(1, "status"));
    await until(() => node.peers.length === 1);
    for (let i = 0; i < 100; i++) node.peers[0]?.send(ENDED("x".repeat(8000)));
    await within(3500, node.endpoint.close());
  });

  test("a client that hung up on one side and does not read is dropped too", async () => {
    const node = await start();
    const slow = await greeted(node.dataDir);
    slow.socket.pause();
    slow.send(frame(1, "status"));
    await until(() => node.peers.length === 1);
    for (let i = 0; i < 400; i++) node.peers[0]?.send(ENDED("x".repeat(8000)));
    slow.socket.end();
    await sleep(50);
    await within(3500, node.endpoint.close());
  });

  test.skipIf(WIN)(
    "a client asks nothing in a directory that another user could have made",
    async () => {
      const node = await start();
      const code = "transport.unsafe_directory";
      fs.chmodSync(join(node.dataDir, "local"), 0o755);
      await expect(connectLocal({ dataDir: node.dataDir })).rejects.toMatchObject({ code });
      fs.chmodSync(join(node.dataDir, "local"), 0o700);
      fs.chmodSync(node.dataDir, 0o777);
      await expect(connectLocal({ dataDir: node.dataDir })).rejects.toMatchObject({ code });
    },
  );

  test("C-03 only a pipe of this machine is a pipe of hostd", () => {
    expect(isPipeName(newPipeName())).toBe(true);
    const [, , , , name] = newPipeName().split("\\");
    for (const bad of [
      `\\\\elsewhere\\pipe\\${name}`,
      `x${newPipeName()}`,
      "\\\\.\\pipe\\other",
      "",
    ])
      expect(isPipeName(bad)).toBe(false);
  });

  test("a socket and key left by a crash are replaced", async () => {
    const dataDir = tempDir();
    const old = "A".repeat(43);
    fs.mkdirSync(join(dataDir, "local"), { mode: 0o700 });
    fs.writeFileSync(keyFile(dataDir), old, { mode: 0o600 });
    if (WIN) fs.writeFileSync(join(dataDir, "local", "pipe"), "hn-leftover");
    else {
      // A socket file without a listener: moved aside before close() would remove it.
      const dead: Server = await listenAt(sock(dataDir), () => {});
      fs.renameSync(sock(dataDir), `${sock(dataDir)}.kept`);
      dead.close();
      fs.renameSync(`${sock(dataDir)}.kept`, sock(dataDir));
    }
    const node = await start(dataDir);
    expect(readKey(dataDir)).not.toBe(old);
    await stillServes(await client(node.dataDir));
  });

  test("a client wants the key of its own data directory, and a running hostd", async () => {
    const node = await start();
    fs.writeFileSync(keyFile(node.dataDir), "B".repeat(43));
    await expect(connectLocal({ dataDir: node.dataDir })).rejects.toMatchObject({
      name: "TransportError",
      code: "transport.wrong_key",
    });
    expect(node.calls).toEqual([]);
    for (const dataDir of [tempDir(), join(tempDir(), "none")])
      await expect(connectLocal({ dataDir })).rejects.toMatchObject({
        code: "transport.not_running",
      });
  });

  test.skipIf(WIN).each([
    ["transport.wrong_key", { status: "welcome", host_version: "1.2.3", key: "C".repeat(43) }],
    ["transport.unsupported_version", { status: "unsupported_version" }],
    ["transport.refused", undefined], // an event before any answer
  ])("what answers %s hears nothing but hello", async (code, result) => {
    const dataDir = tempDir();
    fs.mkdirSync(join(dataDir, "local"), { mode: 0o700 });
    fs.writeFileSync(keyFile(dataDir), "A".repeat(43), { mode: 0o600 });
    let heard = "";
    let hungUp = false;
    const impostor = await listenAt(sock(dataDir), (socket: Socket) => {
      cleanups.push(() => socket.destroy());
      socket.on("error", () => {});
      socket.on("close", () => {
        hungUp = true;
      });
      socket.on("data", (chunk) => {
        heard += String(chunk);
        const { id } = JSON.parse(heard.split("\n")[0] ?? "");
        const answer = { ...result, version: LOCAL_VERSION };
        if (result) socket.write(`${JSON.stringify({ jsonrpc: "2.0", id, result: answer })}\n`);
        socket.write(`${JSON.stringify({ jsonrpc: "2.0", ...ENDED("forged") })}\n`);
      });
    });
    cleanups.push(() => void impostor.close());
    const events: Notice[] = [];
    const onEvent = (event: Notice) => void events.push(event);
    await expect(connectLocal({ dataDir, onEvent })).rejects.toMatchObject({ code });
    expect(events).toEqual([]);
    await until(() => hungUp);
    const said = heard.trim().split("\n");
    expect(said.map((l) => JSON.parse(l).method)).toEqual(["hello"]);
  });
});

/** Refused with this code, and nothing left behind that listens. */
async function refused(dataDir: string, code: string) {
  await expect(start(dataDir)).rejects.toMatchObject({ name: "TransportError", code });
  expect([fs.existsSync(sock(dataDir)), fs.existsSync(keyFile(dataDir))]).toEqual([false, false]);
}
const local = (dir: string, bits: number) => {
  fs.mkdirSync(join(dir, "local"));
  fs.chmodSync(join(dir, "local"), bits);
};

describe("a place that is not safe", () => {
  test.skipIf(WIN).each([
    ["a data directory that its group can write", (d: string) => fs.chmodSync(d, 0o770)],
    ["a data directory that all can write", (d: string) => fs.chmodSync(d, 0o777)],
    ["a data directory that others can write", (d: string) => fs.chmodSync(d, 0o702)],
    ["local/ with mode 0755", (d: string) => local(d, 0o755)],
    ["local/ with mode 0770", (d: string) => local(d, 0o770)],
    ["local/ as a symlink", (d: string) => fs.symlinkSync(tempDir(), join(d, "local"))],
  ])("%s is refused", async (_name, spoil) => {
    const dir = tempDir();
    spoil(dir);
    await refused(dir, "transport.unsafe_directory");
  });

  // Only root can give a directory away.
  test.skipIf(WIN || !ROOT)("local/ of another user is refused", async () => {
    const dir = tempDir();
    local(dir, 0o700);
    fs.chownSync(join(dir, "local"), 65534, 65534);
    await refused(dir, "transport.unsafe_directory");
  });

  test.skipIf(WIN)("a path too long for a socket names HN_DATA_DIR and no path", async () => {
    const dir = join(tempDir(), "d".repeat(120));
    fs.mkdirSync(dir, { mode: 0o700 });
    await refused(dir, "transport.path_too_long");
    const error = await start(dir).catch((e: Error) => e);
    expect((error as Error).message).toContain("HN_DATA_DIR");
    expect((error as Error).message).not.toContain("ddddd");
  });

  test("every directory that a jail profile shows is on the list", async () => {
    const profiles = resolve(import.meta.dir, "../../../../crates/hn-jail/profiles");
    const names = fs.readdirSync(profiles).filter((f) => f.endsWith(".toml"));
    // Bun imports a .toml file as an object.
    const read = await Promise.all(names.map((f) => import(join(profiles, f))));
    const trees = read
      .flatMap(({ default: p }) => [p.linux_read, p.macos_code, p.macos_read])
      .flatMap((list: string[] | undefined) => list ?? [])
      .filter((entry) => !entry.startsWith("$") && entry.endsWith("/**"))
      .map((entry) => entry.slice(0, -3));
    expect(trees).toContain("/usr/lib");
    const listed = VISIBLE_TO_CHILDREN.map((v) => v.replace(/\/(\*\*)?$/, ""));
    const missing = trees.filter((t) => !listed.some((v) => t === v || t.startsWith(`${v}/`)));
    expect(missing).toEqual([]);
  });

  // Needs a real directory in a place that the jail shows, which only root can make. CI's own user skips it.
  test.skipIf(process.platform !== "linux" || !ROOT)(
    "a data directory under /usr/lib is refused, also through a symlink",
    async () => {
      const dir = tempDir("/usr/lib");
      await refused(dir, "transport.visible_to_children");
      const link = join(tempDir(), "link");
      fs.symlinkSync(dir, link);
      await refused(link, "transport.visible_to_children");
    },
  );
});

const AS_NOBODY = ["-n", "-u", "nobody"];
const sudoWorks =
  !WIN && (await runProgram("sudo", [...AS_NOBODY, "true"]).catch(() => null))?.code === 0;

// In CI a missing sudo must fail, not skip.
test.skipIf(WIN || (!sudoWorks && !process.env.CI))(
  "C-09 another OS user cannot connect; the same probe reaches an open socket",
  async () => {
    const open = tempDir("/tmp");
    fs.chmodSync(open, 0o755);
    const probe = join(open, "probe");
    compileProbe(probe);
    fs.chmodSync(probe, 0o755);
    const control = await listenAt(join(open, "ctl"), (s) => s.destroy());
    cleanups.push(() => void control.close());
    fs.chmodSync(join(open, "ctl"), 0o777);
    // Others may pass through the data directory, so that only local/ and the socket keep them out.
    const dataDir = tempDir("/tmp");
    fs.chmodSync(dataDir, 0o755);
    await start(dataDir);
    const targets = JSON.stringify([
      { name: "control", kind: "connect", path: join(open, "ctl") },
      { name: "endpoint", kind: "connect", path: sock(dataDir) },
    ]);
    const rows = (out: string) =>
      out
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l));
    const other = await runProgram("sudo", [...AS_NOBODY, probe, "probe", targets], { cwd: "/" });
    expect(rows(other.out)).toEqual([
      { name: "control", outcome: "reached", code: null },
      { name: "endpoint", outcome: "denied", code: "EACCES" },
    ]);
    const own = await runProgram(probe, ["probe", targets]);
    expect(rows(own.out)[1]).toEqual({ name: "endpoint", outcome: "reached", code: null });
  },
  60_000,
);

// Write data, make instances, change attributes, delete, change the list or the owner, and the generic forms of these.
const PIPE_WRITE = 0x2 | 0x4 | 0x10 | 0x100 | 0x10000 | 0x40000 | 0x80000 | 0x50000000;

test.skipIf(!WIN)(
  "C-09 only the owner, administrators and SYSTEM can write to the pipe",
  async () => {
    const node = await start();
    const name = address(node.dataDir).slice("\\\\.\\pipe\\".length);
    expect(name).toMatch(/^[\w.-]+$/);
    const sid = "[System.Security.Principal.SecurityIdentifier]";
    const script = [
      "$ErrorActionPreference = 'Stop'",
      `$p = New-Object System.IO.Pipes.NamedPipeClientStream('.', '${name}', [System.IO.Pipes.PipeDirection]::InOut)`,
      "$p.Connect(5000)",
      "$acl = $p.GetAccessControl()",
      `'owner|' + $acl.GetOwner(${sid}).Value`,
      "'me|' + [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value",
      `$acl.GetAccessRules($true, $true, ${sid}) | ForEach-Object { 'rule|' + $_.IdentityReference.Value + '|' + $_.AccessControlType + '|' + [int]$_.PipeAccessRights }`,
      "$p.Dispose()",
    ].join("; ");
    const said = await runProgram("powershell", [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      script,
    ]);
    expect([said.code, said.err]).toEqual([0, ""]);
    const rows = said.out
      .trim()
      .split(/\r?\n/)
      .map((l) => l.split("|"));
    // S-1-5-32-544: administrators. S-1-5-18: SYSTEM. S-1-3-4: owner rights.
    const trusted = new Set(["S-1-5-32-544", "S-1-5-18", "S-1-3-4"]);
    for (const [kind, id] of rows) if (kind !== "rule") trusted.add(id as string);
    const rules = rows.filter(([kind]) => kind === "rule");
    expect(rules.length).toBeGreaterThan(0);
    const writers = rules.filter(
      ([, , type, bits]) => type === "Allow" && Number(bits) & PIPE_WRITE,
    );
    expect(writers.filter(([, id]) => !trusted.has(id as string))).toEqual([]);
  },
  30_000,
);
