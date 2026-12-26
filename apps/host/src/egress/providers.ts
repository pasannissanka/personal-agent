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
function isAddress(text: string): boolean {
  const url = URL.canParse(text) ? new URL(text) : undefined;
  if (!url || !isServerName(url) || /[?#]/.test(text)) return false;
  return url.href === text || url.href === `${text}/`;
}

function remoteOf(entry: unknown): Remote {
  if (!isObject(entry)) throw refused();
  const { url, secretRef, ...others } = entry;
  if (Object.keys(others).length > 0) throw refused();
  if (typeof url !== "string" || !isAddress(url)) throw refused();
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
  if (!isObject(entries)) throw refused();
  return new Map(
    Object.entries(entries).map(([name, entry]) => {
      if (name === "" || name.length > MAX_NAME) throw refused();
      return [name, remoteOf(entry)];
    }),
  );
}
