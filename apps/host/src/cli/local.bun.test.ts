// A running hostd and its local clients, end to end but without a jail: the real agentd source and a scripted model.
import { afterEach, expect, test } from "bun:test";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launchUnjailed, localRouting, type ModelScript, serveModel } from "@hn/testkit";
import { LaunchError } from "../launcher/index";
import { connectLocal, type Notice } from "../transport/index";
import { type Io, runCli } from "./index";
import { marksOf } from "./node";

const MAIN = join(import.meta.dir, "../../../agentd/src/main.ts");
const CANARY = "zzcanaryqqqqqqqq";
/** Windows gives a child no socket as descriptor 4, so no run can start there until its launcher comes (P2). */
const WIN = process.platform === "win32";
const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const clean of cleanups.splice(0).reverse()) await clean();
});
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
async function until<T>(get: () => T | undefined | false): Promise<T> {
  for (let i = 0; i < 1000; i++) {
    const got = get();
    if (got) return got;
    await sleep(10);
  }
  throw new Error("condition never held");
}

interface Setup {
  script?: ModelScript;
  routing?: boolean;
  launch?: Io["launch"];
}
/** `hn` without arguments, once it takes clients. */
async function hostd({ script, routing = true, launch }: Setup = {}) {
  const dataDir = fs.mkdtempSync(join(tmpdir(), "hn-serve-"));
  cleanups.push(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  if (routing)
    fs.writeFileSync(join(dataDir, "model-routing.json"), JSON.stringify(localRouting()));
  const llm = await serveModel(script);
  cleanups.push(() => llm.stop());
  const said: string[] = [];
  const stop = new AbortController();
  const HN_LLAMA_PORT = String(llm.port);
  const code = runCli([], {
    env: { HN_DATA_DIR: dataDir, HN_NODE_KEY_PLACE: "file", HN_LLAMA_PORT },
    out: (line) => void said.push(line),
    err: (line) => void said.push(line),
    stop: stop.signal,
    launch: launch ?? (() => launchUnjailed(MAIN)),
  });
  cleanups.push(() => {
    stop.abort();
    return code;
  });
  await until(() => said.some((line) => line.includes("local.listening")));
  async function client() {
    const events: Notice[] = [];
    const connection = await connectLocal({ dataDir, onEvent: (e) => void events.push(e) });
    const ask = async (text: string, typed = true) => connection.request("ask", { text, typed });
    /** Asks, and gives the run's id. */
    const start = async (text: string) => {
      const result = await ask(text);
      if (result.status !== "started") throw new Error(JSON.stringify(result));
      return result.run_id;
    };
    const endOf = (runId: string) =>
      until(() =>
        events
          .flatMap((e) =>
            e.method === "run.ended" && e.params.run_id === runId ? [e.params.end] : [],
          )
          .at(0),
      );
    return { ...connection, events, ask, start, endOf };
  }
  return { llm, said, code, client };
}

test("status says what is in force; stop is acknowledged and ends hostd", async () => {
  const node = await hostd({ ...(WIN && { launch: async () => fakeChild }) });
  const me = await node.client();
  expect(await me.request("status", {})).toEqual({
    status: "host",
    host_version: me.hostVersion,
    agents: { status: "ready" },
    routing: expect.objectContaining({ version: localRouting().version, status: "active" }),
  });
  expect(await me.request("stop", {})).toEqual({ status: "ack" });
  expect(await node.code).toBe(0);
  await me.closed;
  await expect(node.client()).rejects.toMatchObject({ code: "transport.not_running" });
}, 30_000);
const fakeChild = { socket: null, stop: async () => {}, exited: Promise.resolve() };

test("a machine that cannot start agents says why, to status and to a question", async () => {
  const launch = async () => {
    throw new LaunchError("launcher.refused", "no jail here");
  };
  const node = await hostd({ launch });
  const me = await node.client();
  const code = "launcher.refused";
  expect(await me.request("status", {})).toMatchObject({ agents: { status: "unavailable", code } });
  const refused = { status: "refused", code: "agents_unavailable", detail: code };
  expect(await me.ask("hi")).toEqual(refused as never);
}, 30_000);

test("without a routing a question is refused, and status has none", async () => {
  const me = await (await hostd({ routing: false })).client();
  expect(await me.ask("hi")).toEqual({ status: "refused", code: "no_routing" });
  expect(await me.request("status", {})).toMatchObject({ routing: null });
}, 30_000);

test("hostd does not run where it cannot serve", async () => {
  if (WIN) return; // It has no modes to check.
  const dir = fs.mkdtempSync(join(tmpdir(), "hn-serve-"));
  cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.chmodSync(dir, 0o777);
  const err: string[] = [];
  const io = { out: () => {}, err: (line: string) => void err.push(line) };
  const env = { HN_DATA_DIR: dir, HN_NODE_KEY_PLACE: "file" };
  expect(await runCli([], { ...io, env, stop: new AbortController().signal })).toBe(1);
  expect(err.at(-1)).toStartWith("transport.unsafe_directory: ");
});

test.skipIf(WIN)(
  "C-26 two questions, one after another; the log has neither text nor answer",
  async () => {
    const node = await hostd({ script: { answer: `${CANARY}.answer` } });
    const me = await node.client();
    for (let i = 0; i < 2; i++) {
      const id = await me.start(`${CANARY}.question`);
      expect(await me.endOf(id)).toEqual({ outcome: "completed", text: `${CANARY}.answer` });
    }
    expect(node.said.join("\n")).not.toContain(CANARY);
  },
  30_000,
);

test.skipIf(WIN)(
  "C-04 C-19 text that the user did not type is local_only: the main agent may not see it",
  async () => {
    const node = await hostd();
    const me = await node.client();
    const detail = "dispatch.above_clearance";
    const refused = { status: "refused", code: "agents_unavailable", detail };
    // Untrusted, because nothing says that it is trusted.
    expect(marksOf(false)).toEqual({ briefClass: "local_only" });
    expect(await me.ask("from a file", false)).toEqual(refused as never);
    expect(node.llm.requests).toEqual([]);
  },
  30_000,
);

test.skipIf(WIN)(
  "a run outlives the client that asked, and another client can cancel it",
  async () => {
    const node = await hostd({ script: { silent: true } });
    const [first, second] = [await node.client(), await node.client()];
    const id = await first.start("hi");
    await until(() => node.llm.requests.length === 1);
    first.close();
    await first.closed;
    expect(await second.ask("me too")).toEqual({ status: "refused", code: "busy" });
    const other = id.replace(/.$/, (c) => (c === "0" ? "1" : "0"));
    expect(await second.request("run.cancel", { run_id: other })).toMatchObject({
      code: "not_found",
    });
    expect(await second.request("run.cancel", { run_id: id })).toEqual({ status: "ack" });
    // Free again once the run is over.
    let next = await second.ask("again");
    for (let i = 0; next.status === "refused" && i < 500; i++) {
      await sleep(10);
      next = await second.ask("again");
    }
    if (next.status !== "started") throw new Error(JSON.stringify(next));
    await second.request("run.cancel", { run_id: next.run_id });
    expect(await second.endOf(next.run_id)).toEqual({ outcome: "cancelled" });
    // It asked for one run only, and heard of no other.
    expect(second.events).toHaveLength(1);
  },
  30_000,
);

test.skipIf(WIN)(
  "a client hears that hostd stopped its run",
  async () => {
    const node = await hostd({ script: { silent: true } });
    const me = await node.client();
    const id = await me.start("hi");
    await me.request("stop", {});
    expect(await me.endOf(id)).toEqual({ outcome: "failed", code: "run.stopped" });
    expect(await node.code).toBe(0);
  },
  30_000,
);
