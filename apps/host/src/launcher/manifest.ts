/**
 * What a stdio MCP server's manifest and files turn into (C-08, C-21). A manifest only takes grants away from the
 * jail profile: a wish that the profile does not grant is refused, never trimmed. Every function throws on a refusal.
 */
import { realpathSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import type { Redacted } from "@hn/log";
import type { CapabilityManifest } from "@hn/spec-schema";
import { isWithin } from "./places";

type StdioManifest = Extract<CapabilityManifest, { kind: "mcp-stdio" }>;
export type ServerManifest = Pick<
  StdioManifest,
  "kind" | "sandbox" | "fs" | "network" | "secrets" | "limits"
> &
  // Without it the server counts as one with local_only data.
  Partial<Pick<StdioManifest, "data_out">>;
export type Secrets = Readonly<Record<string, Redacted<string>>>;

const SELF = "$SELF";
const TMP = "$TMP";

/** The items that tell hn-jail which grants to take away. */
export function narrowing({ kind, sandbox, fs, network }: ServerManifest): string[] {
  const only = (paths: readonly string[], allowed: readonly string[]) =>
    paths.every((path) => allowed.includes(path));
  if (kind !== "mcp-stdio" || sandbox !== "os") throw new Error("not a jailed stdio server");
  if (!only(fs.read, [SELF, TMP]) || !only(fs.write, [TMP])) throw new Error("not in the profile");
  const items = [];
  if (!fs.read.includes(SELF)) items.push("no-self");
  if (!fs.write.includes(TMP)) items.push(fs.read.includes(TMP) ? "read-only-tmp" : "no-tmp");
  if (network.allow.length === 0) items.push("no-network");
  return items;
}

/** The variables that carry the secrets to hn-jail. Exactly those that the manifest names. */
export function carriedSecrets(manifest: ServerManifest, secrets: Secrets): Record<string, string> {
  const named = manifest.secrets.map(({ env }) => env).sort();
  if (JSON.stringify(named) !== JSON.stringify(Object.keys(secrets).sort())) {
    throw new Error("not the secrets that the manifest names");
  }
  return Object.fromEntries(
    Object.entries(secrets).map(([name, value]) => [`HN_SECRET_${name}`, value.reveal()]),
  );
}

/** The real path of a server's files. The copy must not take the node's data, a whole home or other children's files. */
export function checkedFiles(files: string, dataDir: string): string {
  if (!isAbsolute(files)) throw new Error("relative");
  const real = realpathSync.native(files);
  if ([dataDir, homedir(), tmpdir()].some((dir) => isWithin(real, realpathSync.native(dir)))) {
    throw new Error("it holds more than a server's files");
  }
  return real;
}

/** Puts the real path in place of a leading $SELF. */
export function resolveSelf(value: string, own: string): string {
  return value === SELF || value.startsWith(`${SELF}/`) ? join(own, value.slice(5)) : value;
}

/**
 * The child's binary. The jail makes this one file readable wherever it is, so a link among the server's files must
 * not choose another one, such as hostd's key file.
 */
export function resolveExe(exe: string, own: string): string {
  const path = resolveSelf(exe, own);
  if (path !== exe && !isWithin(realpathSync.native(own), realpathSync.native(path))) {
    throw new Error("the binary is not among the server's files");
  }
  return path;
}
