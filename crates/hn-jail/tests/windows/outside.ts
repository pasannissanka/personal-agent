/**
 * hostd's side of `tests/windows_ways_out.rs`. Sets up what a child must not reach, runs `probe.ts` without the jail and
 * in it, and prints one line for each try: `name|without the jail|in the jail`. Needs an administrator, for the file
 * share and the task.
 *
 * bun outside.ts <base> <hn-jail>, with <base>/{one,two}/{bin/probe.exe,self,tmp}
 */
import { ptr } from "bun:ffi";
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { createSocket } from "node:dgram";
import { once } from "node:events";
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { type AddressInfo, connect, createServer, type Server } from "node:net";
import { homedir, networkInterfaces } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

export interface Targets {
  base: string;
  secret: string;
  profileFile: string;
  openFile: string;
  credential: string;
  pipe: string;
  host: { pid: number; address: number };
  other: { pid: number; address: number; jail: number; tmp: string; name: string };
  ownIp: string;
  tcp4: number;
  tcp6: number;
  udp: number;
  share: string;
  task: string;
}

const LIMITS = ["memory:1073741824", "processes:8", "cpu-rate:10000"];
const name = `hn-jail-test-${process.pid}`;
const secret = Buffer.from("synthetic-secret");

function setUp(command: string, args: string[]) {
  const out = spawnSync(command, args, { encoding: "utf8" });
  if (out.status !== 0) throw new Error(`${command}: ${out.stdout}${out.stderr}`);
}

function jailed(base: string, which: string, jail: string, args: string[]): ChildProcess {
  const [exe, self, tmp] = ["bin\\probe.exe", "self", "tmp"].map((p) => join(base, which, p));
  const request = ["run", "skill-script", exe, self, tmp, homedir(), ...LIMITS, "--", ...args];
  return spawn(jail, request as string[], { stdio: ["ignore", "pipe", "inherit", "pipe"] });
}

const port = (server: { address(): unknown }) => (server.address() as AddressInfo).port;

/** Whether somebody answers on the port that the child has opened. */
async function answers(to: number): Promise<string> {
  const socket = connect(to, "127.0.0.1");
  const result = await Promise.race([
    once(socket, "connect").then(() => "reached"),
    sleep(5000).then(() => "no answer"),
  ]).catch((e: Error) => e.message);
  socket.destroy();
  return result;
}

async function results(child: ChildProcess): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  let text = "";
  let checked: Promise<unknown> | undefined;
  child.stdout?.on("data", (chunk) => {
    text += String(chunk);
    const open = /^port=(\d+)\r?$/m.exec(text)?.[1];
    if (open) checked ??= answers(Number(open)).then((r) => found.set("a port of the child", r));
  });
  const [code] = await once(child, "close");
  // Rows are then missing below, and this says why.
  if (code !== 0) console.error(`a program of the tries ended with ${code}`);
  await checked;
  for (const line of text.split(/\r?\n/)) {
    const [, key, value] = /^([^=]+)=(.*)$/.exec(line) ?? [];
    if (key && value) found.set(key, value);
  }
  return found;
}

async function main(base: string, jail: string) {
  const listen = async (server: Server, ...where: [string] | [number, string]) => {
    server.listen(...(where as [number, string]));
    await once(server, "listening");
    server.unref();
    return server;
  };
  const quiet = () => createServer((socket) => socket.on("error", () => {}).resume());
  const tcp4 = await listen(quiet(), 0, "0.0.0.0");
  const tcp6 = await listen(quiet(), 0, "::1");
  const pipe = `\\\\.\\pipe\\${name}`;
  await listen(quiet(), pipe);
  const udp = createSocket("udp4", (message, from) => udp.send(message, from.port, from.address));
  udp.bind(0, "127.0.0.1");
  await once(udp, "listening");

  const [profileFile, openFile] = [join(homedir(), name), join(base, "open")];
  let other: ChildProcess | undefined;
  try {
    for (const file of [profileFile, openFile, join(base, "two", "tmp", "file")]) {
      writeFileSync(file, "x");
    }
    setUp("icacls", [openFile, "/grant", "*S-1-5-32-545:R"]);
    setUp("cmdkey", [`/generic:${name}`, "/user:sample", "/pass:synthetic"]);
    setUp("net", ["share", `${name}=${base}`, "/grant:everyone,READ"]);
    other = jailed(base, "two", jail, ["wait", String(secret), join(base, "two", "tmp")]);
    const [said] = (await once(other.stdout as NonNullable<typeof other.stdout>, "data")) as [Buffer];
    const own = Object.values(networkInterfaces()).flat();
    const targets: Targets = {
      base,
      secret: String(secret),
      profileFile,
      openFile,
      credential: name,
      pipe,
      host: { pid: process.pid, address: Number(ptr(secret)) },
      other: { ...JSON.parse(String(said)), jail: other.pid, tmp: join(base, "two", "tmp") },
      ownIp: own.find((n) => n?.family === "IPv4" && !n.internal)?.address ?? "",
      tcp4: port(tcp4),
      tcp6: port(tcp6),
      udp: port(udp),
      share: `\\\\127.0.0.1\\${name}\\open`,
      task: name,
    };
    const tmp = join(base, "one", "tmp");
    const config = join(tmp, "config.json");
    writeFileSync(config, JSON.stringify(targets));
    const exe = join(base, "one", "bin", "probe.exe");
    const stdio = ["ignore", "pipe", "inherit"] as const;
    const without = await results(spawn(exe, [config, tmp, "control"], { stdio: [...stdio] }));
    const within = await results(jailed(base, "one", jail, [config, tmp, "jailed"]));
    if (other.exitCode !== null) throw new Error("the other child ended before the tries");
    // The services start their programs a moment later.
    await sleep(5000);
    for (const service of ["wmi", "task"]) {
      for (const [run, found] of [["control", without] as const, ["jailed", within] as const]) {
        const ran = existsSync(join(base, `escaped-${service}-${run}`));
        found.set(`program started by ${service}`, ran ? "reached" : "did not run");
      }
    }
    for (const key of new Set([...without.keys(), ...within.keys()])) {
      if (key !== "port") console.log(`${key}|${without.get(key)}|${within.get(key)}`);
    }
  } finally {
    other?.kill();
    spawnSync("net", ["share", name, "/delete", "/y"]);
    spawnSync("cmdkey", [`/delete:${name}`]);
    spawnSync("schtasks", ["/delete", "/tn", name, "/f"]);
    rmSync(profileFile, { force: true });
  }
  process.exit(0);
}

if (import.meta.main) await main(process.argv[2] ?? "", process.argv[3] ?? "");
