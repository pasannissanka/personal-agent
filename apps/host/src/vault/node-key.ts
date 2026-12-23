/** Finds or creates the node key, from which the database key and the vault key are derived (ADR-0037). */
import { hkdfSync, randomBytes } from "node:crypto";
import * as fs from "node:fs";
import { join } from "node:path";
import { type Redacted, redact } from "@hn/log";
import type { PlatformPort } from "../platform/index";
import { VaultError } from "./errors";

const SERVICE = "Home Node";
const KEY_BYTES = 32;
const MAX_FILE_BYTES = 1024;

export interface Keychain {
  get(name: string): Promise<string | null>;
  set(name: string, value: string): Promise<void>;
}

/** The only use of the OS keychain in the host (C-01). */
export const osKeychain: Keychain = {
  get: async (name) => Bun.secrets.get({ service: SERVICE, name }),
  // "local": on Windows the default lets the entry roam to the user's other computers.
  set: async (name, value) => Bun.secrets.set({ service: SERVICE, name, value, persist: "local" }),
};

export interface NodeKeyOptions {
  /** The database file. Its directory must exist. `<databasePath>.key` says where the key is, or holds it. */
  databasePath: string;
  keychain?: Keychain;
  /** Where a new node keeps its key. "file" is weaker, so it is only for an operator who asks for it. */
  newKey?: "keychain" | "file";
  /** Files where an operator can put the key, as 64 lowercase hex characters. The first that exists counts. */
  credentials?: readonly string[];
}

export interface NodeKeys extends PlatformPort {
  source: "keychain" | "credential" | "file";
  /** The 32 bytes that seal the vault's secrets. */
  vaultKey(): Promise<Redacted<Uint8Array>>;
}

type Found = [source: NodeKeys["source"], key: Uint8Array];

const unavailable = (detail: string) => new VaultError("vault.key_unavailable", detail);

function operatorFiles(): string[] {
  if (process.platform !== "linux") return [];
  const systemd = process.env.CREDENTIALS_DIRECTORY;
  return [...(systemd ? [join(systemd, "hn-node-key")] : []), "/run/secrets/hn-node-key"];
}

function parseKey(text: string, where: string): Uint8Array {
  if (!/^[0-9a-f]{64}$/.test(text)) {
    throw new VaultError("vault.key_invalid", `the node key in ${where} is not 64 hex characters`);
  }
  return Buffer.from(text, "hex");
}

/** The trimmed text of `path`, or undefined when there is no such file. `forbidden` holds mode bits that must be off. */
function readSmallFile(path: string, where: string, forbidden: number): string | undefined {
  let file: number;
  try {
    // O_NONBLOCK: opening a pipe would otherwise wait for a writer. Windows does not define it.
    file = fs.openSync(path, fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK ?? 0));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw unavailable(`cannot read ${where}`);
  }
  try {
    const stat = fs.fstatSync(file);
    if (!stat.isFile() || stat.size > MAX_FILE_BYTES) {
      throw new VaultError("vault.key_invalid", `${where} is not a small regular file`);
    }
    if (process.platform !== "win32" && (stat.mode & forbidden) !== 0) {
      throw new VaultError("vault.key_invalid", `the wrong users have access to ${where}`);
    }
    return fs.readFileSync(file, "utf8").trim();
  } catch (e) {
    throw e instanceof VaultError ? e : unavailable(`cannot read ${where}`);
  } finally {
    fs.closeSync(file);
  }
}

/** Creates `path` complete or not at all, unless it exists. Only reading it afterwards tells whose text it holds. */
function publish(path: string, text: string): void {
  const draft = `${path}.${randomBytes(8).toString("hex")}`;
  try {
    const file = fs.openSync(draft, "wx", 0o600);
    try {
      fs.writeSync(file, text);
      fs.fsyncSync(file);
    } finally {
      fs.closeSync(file);
    }
    // Unlike a rename, a link never replaces a file.
    fs.linkSync(draft, path);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") {
      throw unavailable("cannot write the key file (disk full, or no hard links?)");
    }
  } finally {
    try {
      fs.rmSync(draft, { force: true });
    } catch {
      // The key file may be in place already, so a draft that stays behind must not fail the start.
    }
  }
}

function hasData(path: string): boolean {
  try {
    return (fs.statSync(path, { throwIfNoEntry: false })?.size ?? 0) > 0;
  } catch {
    throw unavailable("cannot look for the database");
  }
}

/** What the key file leads to, or undefined when there is no key file. */
async function readKeyFile(path: string, keychain: Keychain): Promise<Found | undefined> {
  const text = readSmallFile(path, "the key file", 0o077);
  if (text === undefined) return undefined;
  const name = /^keychain:(node-key-[0-9a-f]{16})$/.exec(text)?.[1];
  if (!name) return ["file", parseKey(text, "the key file")];
  const key = await keychain.get(name).catch(() => {
    throw unavailable("the OS keychain failed");
  });
  if (key === null) {
    throw new VaultError("vault.key_missing", "the OS keychain is locked or lost the node key");
  }
  return ["keychain", parseKey(key, "the OS keychain")];
}

/**
 * Writes a new key and then the key file. When another process was first, its key file stays and the entry made here
 * is left over. It opens nothing, while deleting an entry that is in use would lose the database.
 */
async function createKey(keyFile: string, keychain: Keychain, place: "keychain" | "file") {
  const key = randomBytes(KEY_BYTES).toString("hex");
  if (place === "file") {
    publish(keyFile, key);
    return;
  }
  const name = `node-key-${randomBytes(8).toString("hex")}`;
  try {
    await keychain.set(name, key);
    if ((await keychain.get(name)) !== key) throw unavailable("the OS keychain changed the key");
  } catch (e) {
    throw e instanceof VaultError ? e : unavailable("the OS keychain failed");
  }
  publish(keyFile, `keychain:${name}`);
}

async function findKey(options: NodeKeyOptions): Promise<Found> {
  const { databasePath, keychain = osKeychain, newKey = "keychain" } = options;
  for (const path of options.credentials ?? operatorFiles()) {
    const text = readSmallFile(path, "the operator credential", 0o007);
    if (text !== undefined) return ["credential", parseKey(text, "the operator credential")];
  }
  // Look for the database first: another process that is starting writes the key file before it.
  const isNew = !hasData(databasePath) && !hasData(`${databasePath}-wal`);
  const keyFile = `${databasePath}.key`;
  const found = await readKeyFile(keyFile, keychain);
  if (found) return found;
  if (!isNew) {
    // A new key could not open this database and would hide that the old one is lost.
    throw new VaultError("vault.key_missing", "there is a database but no node key");
  }
  await createKey(keyFile, keychain, newKey);
  const created = await readKeyFile(keyFile, keychain);
  if (!created) throw unavailable("the key file is gone");
  return created;
}

/** Rejects with a `VaultError` when the key is missing or unusable. Creates one only when there is no database. */
export async function loadNodeKeys(options: NodeKeyOptions): Promise<NodeKeys> {
  const [source, nodeKey] = await findKey(options);
  const derive = (purpose: string) =>
    redact(new Uint8Array(hkdfSync("sha256", nodeKey, "", `home-node/${purpose}/v1`, KEY_BYTES)));
  return {
    source,
    databaseKey: async () => derive("database"),
    vaultKey: async () => derive("vault"),
  };
}
