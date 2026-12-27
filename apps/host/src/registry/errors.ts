export type RegistryErrorCode =
  | "registry.invalid_event"
  | "registry.invalid_object"
  | "registry.hash_mismatch"
  | "registry.version_exists"
  | "registry.pack_owned"
  | "registry.not_found"
  | "registry.illegal_transition"
  | "registry.already_active"
  | "registry.unsupported_kind"
  | "registry.not_yours"
  | "registry.changed";

/** Messages never hold anything from the object (C-26). */
export class RegistryError extends Error {
  override readonly name = "RegistryError";
  readonly code: RegistryErrorCode;
  /** What the body check found first: a code of the host's own. */
  readonly issue: string | undefined;

  constructor(code: RegistryErrorCode, detail: string, issue?: string) {
    super(`${code}: ${detail}`);
    this.code = code;
    this.issue = issue;
  }
}
