export type PackErrorCode =
  | "pack.missing_manifest"
  | "pack.invalid_json"
  | "pack.invalid_frontmatter"
  | "pack.too_large"
  | "pack.unexpected_file"
  | "pack.not_encodable"
  | "pack.name_mismatch"
  | "pack.list_mismatch"
  | "pack.invalid_section"
  | "pack.invalid_comment"
  | "pack.invalid_fence"
  | "pack.unsupported"
  | "pack.invalid_object";

/** The message is the code alone. `path` is a file of the pack, which may be untrusted, so never log it (C-26). */
export class PackError extends Error {
  override readonly name = "PackError";
  readonly code: PackErrorCode;
  readonly path: string;

  constructor(code: PackErrorCode, path: string) {
    super(code);
    this.code = code;
    this.path = path;
  }
}
