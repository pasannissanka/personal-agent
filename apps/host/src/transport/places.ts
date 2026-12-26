/** Where the endpoint is, and whether this place is private enough for it (ADR-0046). */
import { randomBytes } from "node:crypto";
import { lstatSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join, sep } from "node:path";

export type TransportErrorCode =
  /** Another user could change the data directory, or open the endpoint in it. */
  | "transport.unsafe_directory"
  /** A jail shows this place to children. */
  | "transport.visible_to_children"
  | "transport.path_too_long"
  | "transport.not_running"
  /** What answered is not the hostd of this data directory. */
  | "transport.wrong_key"
  | "transport.unsupported_version"
  /** The same major version, but hostd does not know this request. */
  | "transport.old_host"
  /** hostd answered with a protocol error. */
  | "transport.refused"
  | "transport.closed";

/** Messages are for the owner's terminal and hold no path and nothing from a message (C-26). */
export class TransportError extends Error {
  override readonly name = "TransportError";
  readonly code: TransportErrorCode;

  constructor(code: TransportErrorCode, detail: string) {
    super(`${code}: ${detail}`);
    this.code = code;
  }
}

/** The directories that hn-jail shows to a child on some system, from crates/hn-jail/profiles. */
export const VISIBLE_TO_CHILDREN: readonly string[] = [
  "/usr/lib",
  "/usr/lib64",
  "/usr/share/icu",
  "/usr/share/zoneinfo",
  "/System/Library",
  "/System/Cryptexes",
  "/System/Volumes/Preboot/Cryptexes",
  "/private/var/db/dyld",
  "/private/var/db/timezone",
];

export const IS_WINDOWS = process.platform === "win32";
/** Of a socket path, its closing zero byte included. */
const MAX_PATH_BYTES = process.platform === "linux" ? 108 : 104;

/** The files of the endpoint. The data directory must exist. */
export function placesIn(dataDir: string) {
  // The real path, so that no link hides where it is.
  const local = join(realpathSync(dataDir), "local");
  return {
    local,
    socket: join(local, "hostd.sock"),
    key: join(local, "key"),
    /** On Windows, holds the name of the pipe. */
    pipe: join(local, "pipe"),
  };
}

const unsafe = (detail: string) => new TransportError("transport.unsafe_directory", detail);

/** Throws when another user could have made or changed what is there. Both ends check it. */
export function checkPrivate(dataDir: string): void {
  // Windows has no modes. There the access list of the pipe is the lock, and that of the data directory for the key.
  if (IS_WINDOWS) return;
  const uid = process.getuid?.();
  const data = lstatSync(realpathSync(dataDir));
  if (data.uid !== uid || (data.mode & 0o022) !== 0) {
    throw unsafe("only you may own and write to the data directory");
  }
  const own = lstatSync(placesIn(dataDir).local);
  if (!own.isDirectory() || own.uid !== uid || (own.mode & 0o777) !== 0o700) {
    throw unsafe("local/ in the data directory must be a directory of yours with mode 0700");
  }
}

/** Makes `local/` if it is missing. Throws when a child or another user could reach the endpoint. */
export function preparePlaces(dataDir: string) {
  const places = placesIn(dataDir);
  const { local, socket } = places;
  if (VISIBLE_TO_CHILDREN.some((dir) => local.startsWith(dir + sep))) {
    const detail = "children can see this directory; choose another HN_DATA_DIR";
    throw new TransportError("transport.visible_to_children", detail);
  }
  if (!IS_WINDOWS && Buffer.byteLength(socket) >= MAX_PATH_BYTES) {
    const detail = "the path is too long for a socket; choose a shorter HN_DATA_DIR";
    throw new TransportError("transport.path_too_long", detail);
  }
  mkdirSync(local, { recursive: true, mode: 0o700 });
  checkPrivate(dataDir);
  return places;
}

/** A new file that only this user can read, in place of any other. */
export function writePrivate(path: string, text: string): void {
  rmSync(path, { force: true });
  writeFileSync(path, text, { flag: "wx", mode: 0o600 });
}

/** Nobody can make this pipe before hostd does, because nobody knows its name. */
export const newPipeName = () => `\\\\.\\pipe\\homenode-${randomBytes(16).toString("hex")}`;

/** Only a pipe of this machine: another name could lead to a host elsewhere (C-03). */
export const isPipeName = (name: string) => /^\\\\\.\\pipe\\homenode-[0-9a-f]{32}$/.test(name);
