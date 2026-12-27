// Stands in for hostd: writes down how it runs, then stays or ends with a code.
import { appendFileSync } from "node:fs";

const [label = "?", out = "", code = "stay"] = process.argv.slice(2);
const SECRET = { service: "Home Node trial", name: "node-key" };
const late = new Promise<string>((r) => setTimeout(() => r("no answer in 10 s"), 10_000));

async function secret(): Promise<string> {
  try {
    if (label === "seed") await Bun.secrets.set({ ...SECRET, value: "synthetic" });
    const value = await Bun.secrets.get(SECRET);
    return value === "synthetic" ? "read" : value === null ? "not there" : "wrong";
  } catch (error) {
    return `error ${(error as { code?: string }).code ?? ""} ${(error as Error).message}`;
  }
}

function windowsFacts() {
  const { dlopen, ptr } = require("bun:ffi");
  const k = dlopen("kernel32.dll", {
    GetConsoleWindow: { returns: "ptr" },
    ProcessIdToSessionId: { args: ["u32", "ptr"], returns: "i32" },
  }).symbols;
  const u = dlopen("user32.dll", { IsWindowVisible: { args: ["ptr"], returns: "i32" } }).symbols;
  const id = new Uint32Array(1);
  k.ProcessIdToSessionId(process.pid, ptr(id));
  const window = k.GetConsoleWindow();
  return { session: id[0], window: window ? (u.IsWindowVisible(window) ? "visible" : "hidden") : "none" };
}

const facts = process.platform === "win32" ? windowsFacts() : {};
const user = process.env.USERNAME ?? process.env.USER;
const time = new Date().toISOString().slice(11, 19);
appendFileSync(
  out,
  `${JSON.stringify({ label, time, pid: process.pid, user, ...facts, secret: await Promise.race([secret(), late]) })}\n`,
);
if (code !== "stay") process.exit(Number(code));
setInterval(() => {}, 1000);
