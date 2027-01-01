import { afterEach, expect, it, vi } from "vitest";
import { findBridge, findSetup, type Notice } from "./bridge";

afterEach(() => vi.unstubAllGlobals());

function appAround() {
  const calls: [string, Record<string, unknown>][] = [];
  const callbacks: ((message: unknown) => void)[] = [];
  vi.stubGlobal("__TAURI_INTERNALS__", {
    invoke: async (command: string, args: Record<string, unknown>) => {
      calls.push([command, args]);
      return { status: "ack" };
    },
    transformCallback: (callback: (message: unknown) => void) => callbacks.push(callback),
  });
  const bridge = findBridge();
  if (!bridge) throw new Error("no bridge");
  return { bridge, calls, callbacks };
}

it("is not there without the app", () => {
  expect(findBridge()).toBeUndefined();
  expect(findSetup()).toBeUndefined();
});

it("C-21 opens the window for the setup without a word, and only that window has its command", async () => {
  const { bridge, calls } = appAround();
  await bridge.openSetup();
  await findSetup()?.request("setup.read", {});
  const request = '{"method":"setup.read","params":{}}';
  expect(calls).toEqual([
    ["open_setup", {}],
    ["setup", { request }],
  ]);
});

it("sends the method and its params as one text", async () => {
  const { bridge, calls } = appAround();
  expect(await bridge.request("run.cancel", { run_id: "a" })).toEqual({ status: "ack" });
  const request = '{"method":"run.cancel","params":{"run_id":"a"}}';
  expect(calls).toEqual([["hostd", { request }]]);
});

it("hears the messages in the order of their numbers, and ignores the end of the channel", () => {
  const { bridge, calls, callbacks } = appAround();
  const heard: Notice[] = [];
  bridge.listen((notice) => heard.push(notice));
  expect(calls).toEqual([["hostd", { events: "__CHANNEL__:1" }]]);
  const states = ["starting", "running", "no_answer"] as const;
  const [first, second, third] = states.map((state) => ({ kind: "node", state }) as const);
  const tell = callbacks[0] ?? expect.fail("nobody listens");
  tell({ index: 1, message: second });
  expect(heard).toEqual([]);
  tell({ index: 0, message: first });
  tell({ index: 2, message: third });
  tell({ index: 3, end: true });
  expect(heard).toEqual([first, second, third]);
});
