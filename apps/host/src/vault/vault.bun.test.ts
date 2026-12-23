import { afterEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { redact } from "@hn/log";
import { EventLog, openStore, type Store } from "../store";
import { loadNodeKeys, Vault, VaultError } from "./index";

// Built at run time, so a quoted source line cannot put it in an error.
const CANARY = `zzcanary${"q".repeat(8)}`;
const dirs: string[] = [];
const stores: Store[] = [];
afterEach(() => {
  for (const s of stores.splice(0)) s.close();
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});
function tempDb(): string {
  const dir = fs.mkdtempSync(join(tmpdir(), "hn-vault-"));
  dirs.push(dir);
  return join(dir, "node.db");
}
async function setup(path = tempDb()) {
  const keys = await loadNodeKeys({ databasePath: path, credentials: [], newKey: "file" });
  const store = await openStore({ path, platform: keys });
  stores.push(store);
  return { store, path, vault: await Vault.open(store, keys) };
}
const sealed = (s: Store, ref: string) =>
  s.get("SELECT sealed FROM vault WHERE ref = ?", ref)?.sealed as Uint8Array;
function refused(run: () => unknown, code: string, ...hidden: string[]): VaultError {
  try {
    run();
  } catch (e) {
    expect(e).toBeInstanceOf(VaultError);
    const error = e as VaultError;
    expect(error.code as string).toBe(code);
    const text = [error.message, error.stack, JSON.stringify(e), String(error.cause)];
    for (const secret of hidden) expect([...text, Bun.inspect(e)].join("\n")).not.toContain(secret);
    return error;
  }
  throw new Error(`expected ${code}`);
}

describe("vault", () => {
  test("round trips, overwrites and deletes, and survives a reopen", async () => {
    const { vault, store, path } = await setup();
    const values = { "notion/oauth": "ආයුබෝවන් — 東京 🚀\u0000\n", "a_b-c/d/0": "x".repeat(6000) };
    for (const [ref, value] of Object.entries(values)) vault.set(ref, redact(value));
    for (const ref of ["a", "0", "a".repeat(128)]) vault.set(ref, redact("v"));
    expect(vault.get("a".repeat(128))?.reveal()).toBe("v");
    vault.set("gone", redact("first"));
    vault.set("gone", redact("second"));
    expect(vault.get("gone")?.reveal()).toBe("second");
    expect(vault.delete("gone")).toBe(true);
    expect(vault.delete("gone")).toBe(false);
    expect(vault.get("gone")).toBeUndefined();
    store.close();
    const again = await setup(path);
    for (const [ref, v] of Object.entries(values)) expect(again.vault.get(ref)?.reveal()).toBe(v);
  });

  test("C-21 no plaintext in rows, fresh bytes per seal, no trace in the event log", async () => {
    const { vault, store } = await setup();
    const log = new EventLog(store);
    const before = log.stateHash();
    vault.set("a", redact(CANARY));
    const first = Buffer.from(sealed(store, "a"));
    vault.set("a", redact(CANARY));
    vault.set("b", redact(CANARY));
    const rows = store.all("SELECT * FROM vault ORDER BY ref");
    expect(rows.map((r) => Object.keys(r).sort())).toEqual(Array(2).fill(["ref", "sealed"]));
    for (const row of rows) {
      const bytes = Buffer.from(row.sealed as Uint8Array);
      for (const encoding of ["utf8", "utf16le", "hex", "base64"] as const) {
        expect(bytes.includes(Buffer.from(CANARY).toString(encoding))).toBe(false);
      }
      expect(bytes.equals(first)).toBe(false);
    }
    expect(Buffer.from(sealed(store, "a")).equals(sealed(store, "b"))).toBe(false);
    vault.delete("a");
    expect(store.all("SELECT * FROM event")).toEqual([]);
    expect([log.stateHash(), log.replay()]).toEqual([before, before]);
    // Replay rebuilds state from events; the vault is not state.
    expect(vault.get("b")?.reveal()).toBe(CANARY);
  });

  test("C-21 a moved, truncated, flipped or foreign sealed value is vault.damaged", async () => {
    const { vault, store } = await setup();
    vault.set("a", redact(CANARY));
    const good = Buffer.from(sealed(store, "a"));
    const damaged = (v: Vault, ref = "a") => refused(() => v.get(ref), "vault.damaged", CANARY);
    store.run("INSERT INTO vault VALUES (?, ?)", "moved", good);
    damaged(vault, "moved");
    const vaultKey = async () => redact(new Uint8Array(32).fill(9));
    damaged(await Vault.open(store, { vaultKey }));
    const flipped = [...good.keys()].map((i) => good.map((b, j) => (i === j ? b ^ 1 : b)));
    for (const bytes of [...flipped, good.subarray(0, -1), good.subarray(0, 8), Buffer.alloc(0)]) {
      store.run("UPDATE vault SET sealed = ? WHERE ref = 'a'", Buffer.from(bytes));
      damaged(vault);
    }
  });

  const BAD_REFS = ["", "a".repeat(129), `/${CANARY}`, CANARY.toUpperCase()].concat(
    ["/", "//b", ".b", " b", "\n", "/../b", "é"].map((tail) => `${CANARY}${tail}`),
  );
  test.each(BAD_REFS)("C-21 ref %j is invalid everywhere and is not repeated", async (ref) => {
    const { vault, store } = await setup();
    const hidden = ref ? [ref] : [];
    refused(() => vault.set(ref, redact("v")), "vault.invalid_ref", ...hidden);
    refused(() => vault.get(ref), "vault.invalid_ref", ...hidden);
    refused(() => vault.delete(ref), "vault.invalid_ref", ...hidden);
    expect(store.all("SELECT ref FROM vault")).toEqual([]);
  });

  test("C-21 an empty, malformed or over-64 KiB (UTF-8) secret is refused and the old value stays", async () => {
    const { vault } = await setup();
    const limit = "é".repeat(32 * 1024);
    vault.set("a", redact(limit));
    for (const bad of ["", `${CANARY}\ud800`, `\udc00${CANARY}`, `${limit}a`, "a".repeat(65_537)]) {
      const set = () => vault.set("a", redact(bad));
      refused(set, "vault.invalid_secret", CANARY, "é".repeat(8));
    }
    expect(vault.get("a")?.reveal()).toBe(limit);
  });
});

const FIXTURES = join(import.meta.dir, "../../../../specs/fixtures/ipc-response/v1/valid");
type Response = { jsonrpc: string; id: number; result: Record<string, unknown> };
/** One copy of `node` per string field, with that field replaced. */
function eachString(node: unknown, value: unknown): unknown[] {
  if (typeof node === "string") return [value];
  if (typeof node !== "object" || node === null) return [];
  return Object.entries(node).flatMap(([key, child]) =>
    eachString(child, value).map((changed) =>
      Array.isArray(node)
        ? node.with(Number(key), changed)
        : { ...(node as object), [key]: changed },
    ),
  );
}

// Dispatch does not exist yet. Its card (WS02-P1-09) tests that no handler sends a revealed secret.
describe("vault values in IPC responses", () => {
  test.each(fs.readdirSync(FIXTURES))(
    "C-01 C-21 an unrevealed vault value anywhere in a response goes out as a placeholder: %s",
    async (name) => {
      const { vault } = await setup();
      vault.set("a", redact(CANARY));
      const secret = vault.get("a");
      expect(secret?.reveal()).toBe(CANARY);
      const base: Response = JSON.parse(fs.readFileSync(join(FIXTURES, name), "utf8"));
      const nested = { deep: [secret, { deeper: { secret } }] };
      const responses = [
        { ...base, result: { ...base.result, content: secret } },
        { ...base, result: { ...base.result, content: nested } },
        ...eachString(base, secret),
      ];
      const forms = [responses, structuredClone(responses)].map((r) => JSON.stringify(r));
      forms.push(Bun.inspect(responses, { depth: 20 }), `${String(secret)} ${secret}`);
      for (const form of forms) expect(form).not.toContain(CANARY);
    },
  );

  test("C-01 C-21 a VaultError turned into a response carries no secret", async () => {
    const { vault, store } = await setup();
    vault.set("a", redact(CANARY));
    store.run("INSERT INTO vault VALUES (?, ?)", "moved", sealed(store, "a"));
    const big = redact(CANARY.repeat(5000));
    const errors = [
      refused(() => vault.get("moved"), "vault.damaged", CANARY),
      refused(() => vault.set("A", redact(CANARY)), "vault.invalid_ref", CANARY),
      refused(() => vault.set("b", big), "vault.invalid_secret", CANARY),
    ];
    const content = errors.map((error) => ({ error, message: error.message, text: `${error}` }));
    const response = { jsonrpc: "2.0", id: 1, result: { status: "failed", content } };
    expect(JSON.stringify(response)).not.toContain(CANARY);
    expect(JSON.stringify(structuredClone(response))).not.toContain(CANARY);
  });
});
