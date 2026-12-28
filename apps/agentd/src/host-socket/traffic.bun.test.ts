import { expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { join } from "node:path";
import type { Duplex } from "node:stream";

// On Windows the socket is a pipe that is read and written at the same time, through two file streams.
test("C-09 the host socket loses nothing when both sides talk at once", async () => {
  const pipe = process.platform === "win32" ? "overlapped" : "pipe";
  const child = spawn(process.execPath, [join(import.meta.dir, "traffic.fixture.ts")], {
    stdio: ["ignore", "ignore", "inherit", "ignore", pipe],
  });
  const socket = child.stdio[4] as Duplex;
  const got: string[] = [];
  let rest = "";
  let ended = false;
  child.on("close", () => {
    ended = true;
  });
  socket.on("error", () => {});
  socket.on("data", (chunk) => {
    const lines = (rest + String(chunk)).split("\n");
    rest = lines.pop() ?? "";
    got.push(...lines);
  });
  const sent = Array.from({ length: 2000 }, (_, i) => `host ${i} ${"x".repeat(i % 300)}`);
  for (const [i, line] of sent.entries()) {
    socket.write(`${line}\n`);
    if (i % 10 === 0) await Bun.sleep(1);
  }
  for (let i = 0; i < 1000 && got.length < 4000 && !ended; i++) await Bun.sleep(10);
  expect(got.filter((line) => line.startsWith("host "))).toEqual(sent);
  expect(got.filter((line) => line.startsWith("own "))).toEqual(
    Array.from({ length: 2000 }, (_, i) => `own ${i}`),
  );
  socket.end();
  for (let i = 0; i < 500 && !ended; i++) await Bun.sleep(10);
  child.kill();
  expect(ended).toBe(true);
}, 60_000);
