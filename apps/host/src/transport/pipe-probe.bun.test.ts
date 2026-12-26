// Temporary: how Bun reports unread bytes on a Windows pipe. Goes away with the fix.
import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import type { Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runProgram } from "@hn/testkit";
import { IS_WINDOWS, newPipeName } from "./places";
import { listenAt } from "./socket";

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
/** Connects, then blocks its only thread, so nothing in that process can read. */
const BLOCKED = `
let got = 0, woke = 0;
const s = require("node:net").connect({ path: process.argv[1] }, () => {
  const from = Date.now();
  const how = Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 6000);
  woke = Date.now();
  console.log("PROBE child waited", how, woke - from, "got", got);
});
s.on("data", (d) => { if (got === 0) console.log("PROBE child first data after waking", Date.now() - woke); got += d.length; });
s.on("error", () => {});
s.on("close", () => { console.log("PROBE child got", got, "closed after waking", Date.now() - woke); });
`;

test("what a pipe says when nobody reads", async () => {
  const name = IS_WINDOWS ? newPipeName() : join(mkdtempSync(join(tmpdir(), "hn-")), "s");
  let peer: Socket | undefined;
  const server = await listenAt(name, (socket) => {
    peer = socket;
    socket.on("error", (e) => console.log("PROBE error", (e as NodeJS.ErrnoException).code));
    socket.on("close", () => console.log("PROBE server close"));
    socket.on("drain", () => console.log("PROBE drain"));
  });
  const child = runProgram(process.execPath, ["-e", BLOCKED, name]);
  while (peer === undefined) await sleep(20);
  await sleep(300);
  const s = peer;
  let done = 0;
  const say = (at: string) => {
    const memory = Math.round(process.memoryUsage().rss / 1e6);
    console.log("PROBE", at, "length", s.writableLength, "done", done, "rss", memory);
  };
  for (let round = 0; round < 8; round++) {
    for (let i = 0; i < 50; i++)
      s.write(Buffer.alloc(400_000, 65), () => {
        done++;
      });
    say(`round ${round} at once`);
    await sleep(150);
    say(`round ${round} later`);
  }
  const handle = (s as unknown as { _handle: Record<string, unknown> })._handle;
  for (const k of Object.getOwnPropertyNames(Object.getPrototypeOf(handle)))
    try {
      if (typeof handle[k] === "number") console.log("PROBE handle", k, handle[k]);
    } catch {}
  s.destroy();
  await sleep(300);
  say("destroyed");
  console.log((await child).out.trim());
  say("end");
  server.close();
  expect(true).toBe(true);
}, 20_000);
