// `host-deps`: apps/host runtime dependencies must be a subset of apps/host/deps.allowlist.json (C-05).
// Workspace (`workspace:`) deps are governed by dependency-cruiser (C-05, C-24), except that the
// agent-side packages are refused here too. Agent SDKs are refused even when allowlisted.
// TODO(P1, WS02): extend to the lockfile-resolved transitive closure.
import { exists, readText } from "../fsutil.ts";
import { matchAny } from "../glob.ts";
import {
  type CheckContext,
  type CheckResult,
  type Finding,
  missingInput,
  result,
} from "../types.ts";

export const HOST_PKG = "apps/host/package.json";
export const HOST_ALLOWLIST = "apps/host/deps.allowlist.json";

/** Never allowed in the host, allowlist or not (C-05). */
export const HOST_FORBIDDEN = [
  "@hn/harness-core",
  "@hn/llm",
  "@hn/pack-format",
  "@openai/agents",
  "@openai/agents-*",
  "ai",
  "@ai-sdk/*",
  "@anthropic-ai/*",
  "langchain",
  "@langchain/*",
] as const;

const DEP_FIELDS = ["dependencies", "optionalDependencies", "peerDependencies"] as const;

export interface AllowEntry {
  range?: string;
  reason?: string;
  adr?: string;
}

export function parseAllowlist(json: unknown): Map<string, AllowEntry> {
  const out = new Map<string, AllowEntry>();
  if (json === null || typeof json !== "object") return out;
  const obj = json as Record<string, unknown>;
  const deps = obj.deps ?? obj.dependencies ?? obj.allow;
  if (Array.isArray(deps)) {
    for (const d of deps) {
      if (d && typeof d === "object" && typeof (d as { name?: unknown }).name === "string") {
        out.set((d as { name: string }).name, d as AllowEntry);
      }
    }
  } else if (deps && typeof deps === "object") {
    for (const [name, v] of Object.entries(deps as Record<string, unknown>)) {
      out.set(name, v && typeof v === "object" ? (v as AllowEntry) : {});
    }
  }
  return out;
}

const isForbidden = (name: string): boolean =>
  matchAny(
    HOST_FORBIDDEN.map((p) => `/${p}`),
    name,
  );

export function checkHostDepsData(pkg: unknown, allow: Map<string, AllowEntry>): Finding[] {
  const f: Finding[] = [];
  const p = (pkg ?? {}) as Record<string, Record<string, string> | undefined>;
  for (const field of DEP_FIELDS) {
    for (const [name, spec] of Object.entries(p[field] ?? {})) {
      if (isForbidden(name)) {
        f.push({
          file: HOST_PKG,
          message: `${field}.${name} is forbidden in the host`,
          cids: ["C-05"],
        });
        continue;
      }
      if (String(spec).startsWith("workspace:")) continue;
      const entry = allow.get(name);
      if (!entry) {
        f.push({
          file: HOST_PKG,
          message: `${field}.${name} is not in ${HOST_ALLOWLIST} (add an entry with range, reason and ADR; sensitive path)`,
          cids: ["C-05"],
        });
        continue;
      }
      const isProtocol = /^(catalog|workspace|npm):/.test(String(spec));
      if (entry.range && !isProtocol && entry.range !== spec) {
        f.push({
          file: HOST_PKG,
          message: `${name}@${spec} differs from allowlisted range ${entry.range}`,
          cids: ["C-05"],
        });
      }
    }
  }
  for (const [name, entry] of allow) {
    if (!entry.reason || !String(entry.reason).trim()) {
      f.push({ file: HOST_ALLOWLIST, message: `${name} has no reason`, cids: ["C-05"] });
    }
    if (entry.adr !== undefined && !/^ADR-\d{4}$/.test(String(entry.adr))) {
      f.push({
        file: HOST_ALLOWLIST,
        message: `${name} has adr "${entry.adr}" (expected ADR-NNNN)`,
      });
    }
    if (isForbidden(name))
      f.push({ file: HOST_ALLOWLIST, message: `${name} can never be allowlisted`, cids: ["C-05"] });
  }
  return f;
}

export function checkHostDeps(ctx: CheckContext): CheckResult {
  const { root } = ctx;
  if (!exists(root, HOST_PKG)) return missingInput("host-deps", ctx, HOST_PKG);
  if (!exists(root, HOST_ALLOWLIST)) return missingInput("host-deps", ctx, HOST_ALLOWLIST);
  let pkg: unknown;
  let allow: unknown;
  try {
    pkg = JSON.parse(readText(root, HOST_PKG) ?? "{}");
    allow = JSON.parse(readText(root, HOST_ALLOWLIST) ?? "{}");
  } catch (e) {
    return result("host-deps", [{ message: `invalid JSON: ${(e as Error).message}` }]);
  }
  return result("host-deps", checkHostDepsData(pkg, parseAllowlist(allow)), [
    "transitive closure: P1",
  ]);
}
