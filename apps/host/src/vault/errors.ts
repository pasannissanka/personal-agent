export type VaultErrorCode =
  | "vault.key_missing"
  | "vault.key_invalid"
  | "vault.key_unavailable"
  | "vault.invalid_ref"
  | "vault.invalid_secret"
  | "vault.damaged";

/** Messages never hold a key, a secret, a reference or the operating system's own error text (C-21, C-26). */
export class VaultError extends Error {
  override readonly name = "VaultError";
  readonly code: VaultErrorCode;

  constructor(code: VaultErrorCode, detail: string) {
    super(`${code}: ${detail}`);
    this.code = code;
  }
}
