/**
 * @hn/pack-format: Pure pack codec (Claude Code plugin layout); no I/O.
 * Zone: runtime · Workstream: WS05 · Constraints: C-05, C-24, C-30
 * Architecture: docs/architecture/05-registry.md
 */
export const PACKAGE_NAME = "@hn/pack-format" as const;

export {
  decodePack,
  encodePack,
  type Json,
  type JsonObject,
  OBJECT_DIRS,
  type ObjectDir,
  type Pack,
  type PackDoc,
  type PackFiles,
} from "./codec";
export { type CompileOptions, compilePack } from "./compile";
export { PackError, type PackErrorCode } from "./errors";
