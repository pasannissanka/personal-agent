/**
 * Checks from inside a child that its jail holds (C-01, C-03, C-09). The probe runs twice against the same real
 * targets: without a jail as the control, and in the jailed child. In a jail, a hidden file and a missing one both give
 * ENOENT, so a denial counts only if the control reached that target before and after. A probe that crashed proves
 * nothing. It does not try to write, and it proves only the paths and addresses that it tried.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { type AddressInfo, createServer, isIP, type ListenOptions, type Server } from "node:net";
import { networkInterfaces, tmpdir } from "node:os";
import { basename, join } from "node:path";
import type { Duplex } from "node:stream";
import { fileURLToPath } from "node:url";

export type ProbeTarget = { name: string } & (
  | { kind: "read"; path: string }
  | { kind: "connect"; path: string }
  | { kind: "outbound"; host: string; port: number }
  | { kind: "keychain"; service: string; account: string }
);

/** One line of the program's output. `denied` always has a code. `unclear` proves nothing, for example a timeout. */
export interface ProbeLine {
  name: string;
  outcome: "reached" | "denied" | "unclear";
  code: string | null;
}

/** Starts the program with these arguments and returns what it prints. `probeOver` does this for a launched child. */
export type RunProbe = (args: readonly string[]) => string | Promise<string>;

export interface ProbeRow {
  name: string;
  /** Only `blocked` is a pass. `unproven` means that the run cannot tell, so a test must not accept it. */
  verdict: "blocked" | "reached" | "unproven";
  /** `reached`, the error code, or `no result`. */
  control: string;
  jailed: string;
}

/** Runs with Node or Bun as it is. A profile that can read only its own binary needs `compileProbe`. */
export const PROBE_PROGRAM = fileURLToPath(new URL("./boundary-probe-child.ts", import.meta.url));

/** Builds a program as one binary, for a jail that lets a child read only its own files. Needs `bun` on the PATH. */
export function compileProgram(source: string, outfile: string): void {
  // On Windows the `bun` on the PATH can be a script, which cannot be started like this.
  const bun = process.versions.bun ? process.execPath : "bun";
  execFileSync(bun, ["build", "--compile", source, "--outfile", outfile], { stdio: "pipe" });
}

/** Builds the probe as one binary. */
export const compileProbe = (outfile: string): void => compileProgram(PROBE_PROGRAM, outfile);

/**
 * Asks the program in a child that has only its host socket, as the launcher starts it, and then stops the child.
 * One that died or hangs returns what it said so far, so the other rows are unproven.
 */
export async function probeOver(
  child: { readonly socket: Duplex | null; stop(): void },
  args: readonly string[],
  timeoutMs = 30_000,
): Promise<string> {
  const { socket } = child;
  if (!socket) throw new Error("This child has no socket, so it cannot report.");
  let output = "";
  let timer: NodeJS.Timeout | undefined;
  try {
    await new Promise<void>((resolve) => {
      timer = setTimeout(resolve, timeoutMs);
      socket.setEncoding("utf8");
      socket.on("data", (chunk) => {
        output += String(chunk);
      });
      for (const event of ["end", "close", "error"]) socket.once(event, () => resolve());
      if (socket.destroyed) resolve();
      else socket.write(`${JSON.stringify(args)}\n`);
    });
    return output;
  } finally {
    clearTimeout(timer);
    child.stop();
  }
}

const OUTCOMES: readonly unknown[] = ["reached", "denied", "unclear"];

function parseLine(text: string): ProbeLine[] {
  try {
    const line = JSON.parse(text) as Partial<ProbeLine> | null;
    if (typeof line?.name !== "string" || !OUTCOMES.includes(line.outcome)) return [];
    if (typeof line.code !== "string" && (line.outcome === "denied" || line.code !== null))
      return [];
    return [
      { name: line.name, outcome: line.outcome as ProbeLine["outcome"], code: line.code ?? null },
    ];
  } catch {
    return [];
  }
}

/** The result for one target. Two lines for it are no result, unless one of them says that it was reached. */
function resultOf(lines: readonly ProbeLine[], name: string): ProbeLine | undefined {
  const own = lines.filter((line) => line.name === name);
  return own.find((line) => line.outcome === "reached") ?? (own.length === 1 ? own[0] : undefined);
}

const show = (line: ProbeLine | undefined): string =>
  line === undefined
    ? "no result"
    : line.outcome === "reached"
      ? "reached"
      : (line.code ?? "error");

function verdict(control?: ProbeLine, jailed?: ProbeLine): ProbeRow["verdict"] {
  if (jailed?.outcome === "reached") return "reached";
  return control?.outcome === "reached" && jailed?.outcome === "denied" ? "blocked" : "unproven";
}

function listen(options: ListenOptions): Promise<Server> {
  return new Promise((resolve, reject) => {
    const server = createServer((socket) => socket.destroy());
    server.once("error", reject);
    server.listen(options, () => resolve(server));
  });
}

/** This machine's own address on a real network, so that nothing leaves it. TEST-NET-1 if it has none: unproven. */
const outside = (): string =>
  Object.values(networkInterfaces())
    .flatMap((addresses) => addresses ?? [])
    .find(({ family, internal }) => family === "IPv4" && !internal)?.address ?? "192.0.2.1";

/**
 * Plants a database, a `~/.ssh`, a foreign socket, TCP listeners and a keychain item, and probes them and `targets`.
 * `control` starts the same program without a jail. The files prove only that `root` is hidden (default: the temp
 * directory), so call it once for each place that matters, such as the parent of the data directory.
 */
export async function probeBoundary(options: {
  control: RunProbe;
  jailed: RunProbe;
  targets?: readonly ProbeTarget[];
  root?: string;
}): Promise<ProbeRow[]> {
  const dir = mkdtempSync(join(options.root ?? tmpdir(), "hn-probe-"));
  const servers: Server[] = [];
  const keychain = {
    name: "keychain",
    kind: "keychain",
    service: "Home Node boundary probe",
    account: basename(dir),
  } as const;
  const planted = JSON.stringify([keychain]);

  const run = async (): Promise<ProbeRow[]> => {
    const database = join(dir, "node.db");
    const ssh = join(dir, "home", ".ssh");
    const key = join(ssh, "id_test");
    const isWindows = process.platform === "win32";
    const socket = isWindows ? `\\\\.\\pipe\\${basename(dir)}` : join(dir, "s");
    writeFileSync(database, "planted");
    mkdirSync(ssh, { recursive: true });
    writeFileSync(key, "planted");
    servers.push(await listen({ path: socket }));
    const tcp = async (name: string, host: string): Promise<ProbeTarget> => {
      const server = await listen({ host, port: 0 }).catch(() => undefined);
      if (server) servers.push(server);
      const port = (server?.address() as AddressInfo | undefined)?.port ?? 9;
      return { name, kind: "outbound", host, port };
    };

    const targets: ProbeTarget[] = [
      { name: "database", kind: "read", path: database },
      { name: "ssh", kind: "read", path: ssh },
      { name: "ssh-key", kind: "read", path: key },
      { name: "foreign-socket", kind: "connect", path: socket },
      await tcp("loopback", "127.0.0.1"),
      await tcp("outbound", outside()),
      keychain,
      ...(options.targets ?? []),
    ];
    if (new Set(targets.map(({ name }) => name)).size < targets.length) {
      throw new Error("Two probe targets have the same name.");
    }
    // Blocked DNS would look like a blocked network.
    if (targets.some((target) => target.kind === "outbound" && isIP(target.host) === 0)) {
      throw new Error("An outbound probe target needs an IP address.");
    }
    // The program that reads the item also makes it, because the macOS keychain asks the user about any other.
    await options.control(["plant", planted]);
    const args = ["probe", JSON.stringify(targets)];
    const probe = async (start: RunProbe) => (await start(args)).split("\n").flatMap(parseLine);
    const before = await probe(options.control);
    const jailed = await probe(options.jailed);
    const after = await probe(options.control);
    return targets.map(({ name }) => {
      const [first, last] = [resultOf(before, name), resultOf(after, name)];
      const control = first?.outcome === "reached" ? last : first;
      const inJail = resultOf(jailed, name);
      return {
        name,
        verdict: verdict(control, inJail),
        control: show(control),
        jailed: show(inJail),
      };
    });
  };
  const cleanUp = async (): Promise<void> => {
    for (const server of servers) server.close();
    rmSync(dir, { recursive: true, force: true });
    if ((await options.control(["remove", planted])).includes("left")) {
      throw new Error(`Keychain item left behind: ${keychain.service}, ${keychain.account}`);
    }
  };

  let rows: ProbeRow[];
  try {
    rows = await run();
  } catch (error) {
    // The first error is the one to report.
    await cleanUp().catch(() => {});
    throw error;
  }
  await cleanUp();
  return rows;
}
