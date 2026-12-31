import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { isServerName } from "./dial";
import { EgressError, type Remote } from "./types";

const MAX_NAME = 64;
const MAX_REF = 128;
/** Only a provider's own secrets: never a connector's token, and never a key that stands here by mistake (C-21). */
const SECRET_REF = /^provider\/[a-z0-9_-]+$/;

const refused = () => new EgressError("egress.bad_providers", "not a valid model providers file");

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** True only for an address that is called exactly as it is written, so that the user sees where a key goes. */
export function isProviderAddress(text: string): boolean {
  const url = URL.canParse(text) ? new URL(text) : undefined;
  if (!url || !isServerName(url) || /[?#]/.test(text)) return false;
  return url.href === text || url.href === `${text}/`;
}

const addressOf = (url: string) => createHash("sha256").update(url).digest("hex").slice(0, 16);
/** The name that a setup gives to a key: with the address that the key was given for, and another one for each key. */
const SETUP_KEY = /-([0-9a-f]{16})(?:-[0-9a-f]{8})?$/;

export const keyRefFor = (provider: string, url: string, id: string) =>
  `provider/${provider}-${addressOf(url)}-${id}`;

/** Whether a setup stored this key for this provider at this address, and not the user under a name of their own. */
export const isSetupKey = (provider: string, { url, secretRef = "" }: Remote): boolean => {
  const name = `provider/${provider}-${addressOf(url)}`;
  return secretRef.startsWith(name) && /^(?:-[0-9a-f]{8})?$/.test(secretRef.slice(name.length));
};

/** False for a key that a setup stored for another address: a file changed by hand does not move it (C-21). */
export function isKeyFor({ url, secretRef = "" }: Remote): boolean {
  const address = SETUP_KEY.exec(secretRef)?.[1];
  return address === undefined || address === addressOf(url);
}

function remoteOf(entry: unknown): Remote {
  if (!isObject(entry)) throw refused();
  const { url, secretRef, ...others } = entry;
  if (Object.keys(others).length > 0) throw refused();
  if (typeof url !== "string" || !isProviderAddress(url)) throw refused();
  if (typeof secretRef !== "string" || secretRef.length > MAX_REF || !SECRET_REF.test(secretRef)) {
    throw refused();
  }
  return { url, secretRef };
}

/**
 * The model providers that the user has set up, by the name that the routing gives them. None without a file. One wrong
 * entry refuses the whole file (ADR-0047).
 */
export function loadProviders(file: string): Map<string, Remote> {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return new Map();
    throw refused();
  }
  let entries: unknown;
  try {
    entries = JSON.parse(text);
  } catch {
    // The parser's own message quotes the file.
    throw refused();
  }
  return providersIn(entries);
}

export function providersIn(entries: unknown): Map<string, Remote> {
  if (!isObject(entries)) throw refused();
  return new Map(
    Object.entries(entries).map(([name, entry]) => {
      if (name === "" || name.length > MAX_NAME) throw refused();
      return [name, remoteOf(entry)];
    }),
  );
}
