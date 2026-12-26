// Temporary: how Bun reports unread bytes on a Windows pipe. Goes away with the fix.
import { expect, test } from "bun:test";
import type { Socket } from "node:net";
import { newPipeName } from "./places";
import { connectTo, listenAt } from "./socket";

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
test.skipIf(process.platform !== "win32")(
  "what a pipe says when nobody reads",
  async () => {
    const name = newPipeName();
    let peer: Socket | undefined;
    const server = await listenAt(name, (socket) => {
      peer = socket;
      socket.on("error", (e) =>
        console.log("PROBE server error", (e as NodeJS.ErrnoException).code),
      );
      socket.on("close", () => console.log("PROBE server close"));
    });
    const client = await connectTo(name);
    let got = 0;
    client.on("data", (d) => {
      got += d.length;
    });
    client.on("end", () => console.log("PROBE client end", got));
    client.on("close", () => console.log("PROBE client close", got));
    client.on("error", (e) => console.log("PROBE client error", (e as NodeJS.ErrnoException).code));
    await sleep(100);
    client.pause();
    const s = peer as Socket;
    let done = 0;
    const say = (at: string) => {
      const handle = (s as unknown as { _handle?: { bufferedAmount?: number } })._handle;
      const memory = Math.round(process.memoryUsage().rss / 1e6);
      console.log(
        "PROBE",
        at,
        s.writableLength,
        s.writableNeedDrain,
        s.bytesWritten,
        done,
        handle?.bufferedAmount,
        memory,
        got,
      );
    };
    for (let i = 0; i < 400; i++) {
      s.write(Buffer.alloc(40_000, 65), () => {
        done++;
      });
      if (i % 100 === 0) say(`write ${i}`);
    }
    await sleep(300);
    say("later");
    s.destroy();
    await sleep(300);
    say("destroyed");
    client.resume();
    await sleep(1000);
    say("resumed");
    client.destroy();
    server.close();
    expect(true).toBe(true);
  },
  20_000,
);
