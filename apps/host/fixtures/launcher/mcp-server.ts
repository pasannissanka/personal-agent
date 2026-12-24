// A stand-in for a stdio MCP server, compiled and launched by src/launcher/jail.bun.test.ts. It runs
// inside the jail with $SELF as its argument, takes one JSON message per line on stdin, and answers on
// stdout: what it sees of itself, or nothing at all while it uses the CPU for ever.
import { fstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";

const kind = (fd: number) => {
  const found = fstatSync(fd);
  return found.isFIFO() ? "fifo" : found.isSocket() ? "socket" : "other";
};

for await (const line of createInterface({ input: process.stdin })) {
  const { echo, spin } = JSON.parse(line) as { echo?: string; spin?: boolean };
  if (spin) for (;;);
  const answer = {
    echo,
    stdio: [kind(0), kind(1)],
    secret: process.env.NOTES_TOKEN,
    file: readFileSync(join(process.argv[2] ?? "", "data"), "utf8"),
  };
  process.stdout.write(`${JSON.stringify(answer)}\n`);
}
