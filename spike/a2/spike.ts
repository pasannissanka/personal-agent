// P0-SPK-a2 throwaway. Compiled with `bun build --compile`; prints one JSON result.
// Default: OS keychain round trip through Bun.secrets (Keychain, Credential Manager, libsecret).
// --fallback-file <dir>: the headless fallback, an operator-provided or generated 0600 key file.

import { randomBytes } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { secrets } from "bun";

type Step = { ok: boolean; ms: number; detail?: unknown };
const steps: Record<string, Step> = {};
const result: Record<string, unknown> = {
  platform: `${process.platform}-${process.arch}`,
  bun: Bun.version,
  steps,
};

async function step<T>(name: string, fn: () => T | Promise<T>): Promise<T> {
  const t = performance.now();
  try {
    const out = await fn();
    steps[name] = { ok: true, ms: +(performance.now() - t).toFixed(1), detail: out };
    return out;
  } catch (e) {
    steps[name] = { ok: false, ms: +(performance.now() - t).toFixed(1), detail: String(e) };
    throw e;
  }
}

// A 32-byte DB key as hex plus a non-ASCII suffix, so encoding bugs show up.
const value = `${randomBytes(32).toString("hex")}-ключ-🔑`;
const id = { service: `hn-spike-a2-${process.pid}-${Date.now()}`, name: "db-key" };

async function keychain() {
  result.backend = "Bun.secrets";
  await step("write", () => secrets.set({ ...id, value }));
  await step("read", async () => {
    const got = await secrets.get(id);
    if (got !== value) throw new Error(`read back ${got === null ? "null" : "a different value"}`);
    return "matches";
  });
  await step("overwrite", async () => {
    await secrets.set({ ...id, value: `${value}-2` });
    if ((await secrets.get(id)) !== `${value}-2`) throw new Error("overwrite not visible");
    return "matches";
  });
  await step("delete", async () => {
    const deleted = await secrets.delete(id);
    const after = await secrets.get(id);
    if (!deleted || after !== null) throw new Error(`deleted=${deleted} after=${after}`);
    return "gone";
  });
}

async function fallbackFile(dir: string) {
  // Order of preference: systemd LoadCredential, a Docker secret, then a generated key file in the data dir.
  result.backend = "file";
  const provided = [
    process.env.CREDENTIALS_DIRECTORY && join(process.env.CREDENTIALS_DIRECTORY, "hn-db-key"),
    "/run/secrets/hn-db-key",
  ].find((p) => p && existsSync(p));
  result.source = provided ?? "generated";
  const file = provided ?? join(dir, "db-key");
  if (!provided) {
    await step("write", () => {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      writeFileSync(file, value, { mode: 0o600, flag: "wx" });
      chmodSync(file, 0o600);
      return file;
    });
  }
  await step("permissions", () => {
    if (process.platform === "win32") return "skipped on Windows";
    const mode = statSync(file).mode & 0o777;
    if (mode & 0o077) throw new Error(`mode ${mode.toString(8)} is readable by group or others`);
    return mode.toString(8);
  });
  await step("read", () => {
    const got = readFileSync(file, "utf8");
    if (!provided && got !== value) throw new Error("read back a different value");
    return provided ? `read ${got.length} chars from provided credential` : "matches";
  });
  if (!provided) {
    await step("delete", () => {
      rmSync(file);
      if (existsSync(file)) throw new Error("still exists");
      return "gone";
    });
  }
}

let exit = 0;
try {
  const i = process.argv.indexOf("--fallback-file");
  if (i > 0) await fallbackFile(process.argv[i + 1] ?? "./hn-spike-a2-data");
  else await keychain();
  result.pass = Object.values(steps).every((s) => s.ok);
} catch (e) {
  result.pass = false;
  result.error = String(e);
  exit = 1;
  // Never leave a test secret behind in a real keychain.
  await secrets.delete(id).catch(() => {});
}
console.log(JSON.stringify(result, null, 2));
process.exit(exit);
