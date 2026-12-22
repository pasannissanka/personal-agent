// expect: lint/style/noRestrictedImports, plugin/bun-spawn
// The runtime zone never imports Bun APIs (C-01, C-03, C-06).
import { spawn } from "bun";

export const child = spawn(["true"]);
