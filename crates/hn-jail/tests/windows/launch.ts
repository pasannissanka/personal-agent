/**
 * Starts hn-jail as hostd's launcher does: descriptor 3 for the status and 4 for the child's channel. Writes what came
 * back to `<out>/{status,stdout,stderr,host}` and exits with hn-jail's code.
 *
 * bun launch.ts <out> <hn-jail> <arguments of hn-jail>
 *
 * <out>/send, if it is there, is a JSON message for the child. HN_TEST_WITHOUT names a descriptor to leave out. With
 * HN_TEST_DETACHED, hn-jail is not in Bun's own job object, which would end it together with Bun.
 */
import { spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Duplex } from "node:stream";

const [out = "", jail = "", ...args] = process.argv.slice(2);
const { HN_TEST_WITHOUT: without, HN_TEST_DETACHED: detached, ...env } = process.env;
const kind = (n: number) => (without === String(n) ? "ignore" : "pipe");
// The canary is open here and in hn-jail. The child must not have it.
const canary = kind(5) === "pipe" ? "pipe" : "ignore";
const child = spawn(jail, args, {
  env,
  detached: detached !== undefined,
  stdio: ["ignore", "pipe", "pipe", kind(3), kind(4) === "pipe" ? "overlapped" : "ignore", canary],
});
const names = ["", "stdout", "stderr", "status", "host"];
const said: Record<string, string> = {};
for (const [n, name] of names.entries()) {
  if (name === "") continue;
  said[name] = "";
  child.stdio[n]?.on("error", () => {});
  child.stdio[n]?.on("data", (chunk) => {
    said[name] += String(chunk);
  });
}
const host = child.stdio[4] as Duplex | null;
const message = join(out, "send");
if (host && existsSync(message)) {
  host.write(`${JSON.stringify(JSON.parse(readFileSync(message, "utf8")))}\n`);
  // The answer to it and the child's first request.
  host.on("data", () => (said.host ?? "").split("\n").length > 2 && host.end());
}
const timer = setTimeout(() => child.kill(), 40_000);
child.on("close", (code) => {
  clearTimeout(timer);
  for (const [name, text] of Object.entries(said)) writeFileSync(join(out, name), text);
  process.exit(code ?? 99);
});
