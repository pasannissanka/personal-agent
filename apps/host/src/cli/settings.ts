/**
 * `settings.json` in the data directory: what hostd needs at its start when nobody gives it variables, as under a
 * service manager. Never a secret (C-21), and nothing about the jail or the programs in it (C-07).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CliError } from "./errors";

export interface Settings {
  /** The port of a llama-server on this machine. */
  llamaServerPort?: number;
  /** Where a new node key goes. One that is there already stays where it is (ADR-0037). */
  nodeKeyPlace?: "keychain" | "file";
}

export const settingsFile = (dataDir: string) => join(dataDir, "settings.json");

export const isPort = (value: unknown): value is number =>
  Number.isInteger(value) && Number(value) > 0 && Number(value) < 65536;

export const isKeyPlace = (value: unknown): value is "keychain" | "file" =>
  value === "keychain" || value === "file";

const refused = (reason: string) => new CliError("cli.bad_setting", `settings.json ${reason}`);

/** Refuses the whole file for one wrong entry. No message holds a value, because it could be a secret (C-21). */
export function readSettings(dataDir: string): Settings {
  let text: string;
  try {
    text = readFileSync(settingsFile(dataDir), "utf8");
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    // hostd makes the data directory. When a part of its path is a file, that fails there.
    if (code === "ENOENT" || code === "ENOTDIR") return {};
    throw refused("cannot be read");
  }
  let entries: unknown;
  try {
    entries = JSON.parse(text);
  } catch {
    // The parser's own message quotes the file.
    throw refused("is not JSON");
  }
  return settingsIn(entries);
}

export function settingsIn(entries: unknown): Settings {
  if (typeof entries !== "object" || entries === null || Array.isArray(entries)) {
    throw refused("is not a JSON object");
  }
  const settings: Settings = {};
  for (const [name, value] of Object.entries(entries)) {
    if (name === "llamaServerPort") {
      if (!isPort(value)) throw refused("has a llamaServerPort that is not a port");
      settings.llamaServerPort = value;
    } else if (name === "nodeKeyPlace") {
      if (!isKeyPlace(value)) throw refused("has a nodeKeyPlace that is not keychain or file");
      settings.nodeKeyPlace = value;
    } else {
      // Someone could have put a key in place of a name.
      const shown = /^[a-z_-]{1,40}$/i.test(name) ? `: ${name}` : "";
      throw refused(`has an unknown setting${shown}`);
    }
  }
  return settings;
}
