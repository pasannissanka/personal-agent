/**
 * hostd module `vault`: provider and connector secrets, and the node key. Owning workstream: WS02. Constraints: C-01, C-21.
 * Architecture: docs/architecture/01-trust-zones-and-processes.md, ADR-0037 (see CONSTRAINTS.md for rules).
 */
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { type Redacted, redact } from "@hn/log";
import type { Store } from "../store/index";
import { VaultError } from "./errors";
import type { NodeKeys } from "./node-key";

export { VaultError, type VaultErrorCode } from "./errors";
export {
  type Keychain,
  loadNodeKeys,
  type NodeKeyOptions,
  type NodeKeys,
  osKeychain,
} from "./node-key";

const CIPHER = "aes-256-gcm";
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const MAX_SECRET_BYTES = 64 * 1024;
const MAX_REF = 128;

function checkRef(ref: string): void {
  if (ref.length > MAX_REF || !/^[a-z0-9_-]+(?:\/[a-z0-9_-]+)*$/.test(ref)) {
    throw new VaultError("vault.invalid_ref", "not a vault reference");
  }
}

/** Secrets by reference, such as `notion/oauth`. Call `reveal()` only where the secret is used. */
export class Vault {
  readonly #store: Store;
  readonly #key: Redacted<Uint8Array>;

  private constructor(store: Store, key: Redacted<Uint8Array>) {
    this.#store = store;
    this.#key = key;
  }

  static async open(store: Store, keys: Pick<NodeKeys, "vaultKey">): Promise<Vault> {
    return new Vault(store, await keys.vaultKey());
  }

  /** Replaces what `ref` held. */
  set(ref: string, secret: Redacted<string>): void {
    checkRef(ref);
    const text = Buffer.from(secret.reveal(), "utf8");
    // Half of a surrogate pair does not survive UTF-8, so the secret would come back changed.
    const isWellFormed = text.toString("utf8") === secret.reveal();
    if (!isWellFormed || text.length === 0 || text.length > MAX_SECRET_BYTES) {
      const detail = `a secret is well-formed text of 1 to ${MAX_SECRET_BYTES} bytes`;
      throw new VaultError("vault.invalid_secret", detail);
    }
    const nonce = randomBytes(NONCE_BYTES);
    const cipher = createCipheriv(CIPHER, this.#key.reveal(), nonce);
    // Binds the value to its reference, so that a row cannot stand in for another.
    cipher.setAAD(Buffer.from(ref));
    const body = Buffer.concat([cipher.update(text), cipher.final()]);
    const sealed = Buffer.concat([nonce, cipher.getAuthTag(), body]);
    this.#store.run("INSERT OR REPLACE INTO vault (ref, sealed) VALUES (?, ?)", ref, sealed);
  }

  get(ref: string): Redacted<string> | undefined {
    checkRef(ref);
    const row = this.#store.get("SELECT sealed FROM vault WHERE ref = ?", ref);
    if (!row) return undefined;
    try {
      const sealed = Buffer.from(row.sealed as Uint8Array);
      const nonce = sealed.subarray(0, NONCE_BYTES);
      const options = { authTagLength: TAG_BYTES };
      const decipher = createDecipheriv(CIPHER, this.#key.reveal(), nonce, options);
      decipher.setAAD(Buffer.from(ref));
      decipher.setAuthTag(sealed.subarray(NONCE_BYTES, NONCE_BYTES + TAG_BYTES));
      const body = decipher.update(sealed.subarray(NONCE_BYTES + TAG_BYTES));
      return redact(Buffer.concat([body, decipher.final()]).toString("utf8"));
    } catch {
      throw new VaultError("vault.damaged", "this node key cannot open the stored secret");
    }
  }

  /** True when there was a secret. */
  delete(ref: string): boolean {
    checkRef(ref);
    return this.#store.get("DELETE FROM vault WHERE ref = ? RETURNING ref", ref) !== undefined;
  }
}
