/**
 * agentd as its own entry point starts it, but over a pipe: `src/main.ts` looks for a Unix socket and refuses on
 * Windows until WS03-P2-04. Compiled by `tests/windows.rs`.
 */
import { createReadStream, createWriteStream, fstatSync } from "node:fs";
import { Duplex } from "node:stream";
import { startAgentd } from "../../../../apps/agentd/src/agentd";

for (const other of [3, 5]) {
  try {
    fstatSync(other);
    console.log(`has descriptor ${other}`);
  } catch {
    console.log(`no descriptor ${other}`);
  }
}
const readable = createReadStream("", { fd: 4, autoClose: false });
const writable = createWriteStream("", { fd: 4, autoClose: false });
const code = await startAgentd(Duplex.from({ readable, writable })).closed;
console.log(code);
process.exit(code === "host.closed" ? 0 : 70);
