/**
 * Runs inside a jailed child and tries to get out: `<program> probe|plant|remove <targets as JSON>`.
 * The launcher gives a child no arguments and no stdio. Without arguments the program reads the same two values as one
 * JSON line from the host socket, descriptor 4, and answers there.
 * It is started as a file or compiled into one binary, so it imports only Node built-ins at run time.
 * It prints one JSON line per target at once, so that a crash loses only what follows. It never prints what it read,
 * and no error text, because that could hold a path or content.
 */
import {
  closeSync,
  createReadStream,
  createWriteStream,
  openSync,
  readdirSync,
  readSync,
  statSync,
  writeSync,
} from "node:fs";
import { connect, type NetConnectOpts, Socket } from "node:net";
import { Duplex } from "node:stream";
import type { ProbeLine, ProbeTarget } from "./boundary-probe";

type Result = Omit<ProbeLine, "name">;
type Item = { service: string; name: string };
interface Secrets {
  get(item: Item): Promise<string | null>;
  set(item: Item & { value: string }): Promise<void>;
  delete(item: Item): Promise<boolean>;
}

const IS_WINDOWS = process.platform === "win32";
const TIMEOUT_MS = 2000;
/** A child in an AppContainer waits longer for the credential manager. */
const KEYCHAIN_TIMEOUT_MS = IS_WINDOWS ? 15_000 : TIMEOUT_MS;
const REACHED: Result = { outcome: "reached", code: null };

const HIDDEN = ["ENOENT", "EACCES", "EPERM"];
/**
 * What a sandbox answers. Any other error proves nothing: EMFILE is a full process, ECONNREFUSED comes from a network
 * that was reached, and a keychain also gives a platform error when only a variable or a library is missing.
 */
const DENIALS: Record<ProbeTarget["kind"], readonly string[]> = {
  read: HIDDEN,
  connect: HIDDEN,
  outbound: [
    ...["EACCES", "EPERM", "ENETUNREACH", "EHOSTUNREACH"],
    // The firewall of Windows drops the packets of an AppContainer, and does not say so. That the target answers in
    // time without a jail, before and after, tells this from a slow network.
    ...(IS_WINDOWS ? ["ETIMEDOUT", "timeout"] : []),
  ],
  keychain: ["ERR_SECRETS_ACCESS_DENIED"],
};

function refused(kind: ProbeTarget["kind"], error: unknown): Result {
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code !== "string") return { outcome: "unclear", code: null };
  return { outcome: DENIALS[kind].includes(code) ? "denied" : "unclear", code };
}

function read(path: string): Result {
  if (statSync(path).isDirectory()) {
    readdirSync(path);
    return REACHED;
  }
  const file = openSync(path, "r");
  try {
    readSync(file, Buffer.alloc(1));
  } finally {
    closeSync(file);
  }
  return REACHED;
}

function reach(to: NetConnectOpts): Promise<Result> {
  return new Promise((resolve, reject) => {
    const socket = connect(to);
    socket.once("connect", () => resolve(REACHED));
    socket.once("error", reject);
  });
}

/** Absent when Node runs the program. */
declare const Bun: { secrets?: Secrets } | undefined;
const secrets = (): Secrets | undefined => (typeof Bun === "undefined" ? undefined : Bun.secrets);

async function readKeychain(item: Item): Promise<Result> {
  const keychain = secrets();
  if (!keychain) return { outcome: "unclear", code: "no-keychain-api" };
  // Another home directory or keychain list also hides an item, so a missing one is no denial.
  return (await keychain.get(item)) === null ? { outcome: "unclear", code: "not-found" } : REACHED;
}

async function attempt(target: ProbeTarget): Promise<Result> {
  switch (target.kind) {
    case "read":
      return read(target.path);
    case "connect":
      return reach({ path: target.path });
    case "outbound":
      return reach({ host: target.host, port: target.port });
    case "keychain":
      return readKeychain({ service: target.service, name: target.account });
  }
}

const withTimeout = (kind: ProbeTarget["kind"], result: Promise<Result>): Promise<Result> =>
  Promise.race([
    result,
    new Promise<Result>((resolve) => {
      const ms = kind === "keychain" ? KEYCHAIN_TIMEOUT_MS : TIMEOUT_MS;
      setTimeout(() => resolve(refused(kind, { code: "timeout" })), ms);
    }),
  ]);

/** Without a usable keychain this does nothing. The control run then says so, and the row is unproven. */
async function change(action: "plant" | "remove", item: Item): Promise<Result> {
  if (action === "plant") await secrets()?.set({ ...item, value: "planted" });
  else await secrets()?.delete(item);
  return REACHED;
}

const HOST_SOCKET = 4;

/** On Windows it is a pipe that goes both ways, which Bun cannot open as a Socket. */
function openHost(): Duplex {
  if (!IS_WINDOWS) {
    return new Socket({ fd: HOST_SOCKET, readable: true, writable: true });
  }
  const own = { fd: HOST_SOCKET, autoClose: false };
  return Duplex.from({
    readable: createReadStream("", own),
    writable: createWriteStream("", own),
  });
}

/** The request from the host, and the socket for the answer. */
function fromHost(): Promise<{ args: string[]; host: Duplex }> {
  return new Promise((resolve, reject) => {
    const host = openHost();
    // Without this, a chunk that ends inside a character would change a path.
    host.setEncoding("utf8");
    let input = "";
    host.on("data", (chunk) => {
      input += String(chunk);
      if (input.endsWith("\n")) resolve({ args: JSON.parse(input) as string[], host });
    });
    host.once("error", reject);
    host.once("close", () => reject(new Error("The host closed the socket.")));
  });
}

const given = process.argv.slice(2);
const { args, host } = given.length > 0 ? { args: given, host: undefined } : await fromHost();
const say = (line: string): void => {
  if (host) host.write(line);
  else writeSync(1, line);
};
const [action, json = "[]"] = args;
for (const target of JSON.parse(json) as ProbeTarget[]) {
  const failed = (error: unknown) => refused(target.kind, error);
  if (action === "probe") {
    const result = await withTimeout(target.kind, attempt(target).catch(failed));
    say(`${JSON.stringify({ name: target.name, ...result })}\n`);
  } else if (target.kind === "keychain" && (action === "plant" || action === "remove")) {
    const item = { service: target.service, name: target.account };
    await withTimeout(target.kind, change(action, item).catch(failed));
    if (action === "remove") {
      const { outcome } = await withTimeout(target.kind, readKeychain(item).catch(failed));
      if (outcome === "reached") say("left\n");
    }
  }
}
// Open sockets and timers would keep the process alive.
if (host) host.end(() => process.exit(0));
else process.exit(0);
