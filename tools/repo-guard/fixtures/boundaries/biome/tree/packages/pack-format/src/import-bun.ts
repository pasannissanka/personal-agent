// expect: lint/style/noRestrictedImports
// The runtime zone never imports Bun APIs (C-01, C-03, C-06).
import { file } from "bun";

export const read = file;
