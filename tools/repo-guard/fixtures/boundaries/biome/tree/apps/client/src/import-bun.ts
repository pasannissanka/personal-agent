// expect: plugin/bun-spawn
// No noRestrictedImports covers the client zone: the plugin bans spawn, $ and whole-module imports
// of "bun" everywhere outside launcher/ (C-06).
import * as bunApi from "bun";
import { default as bunDefault, spawn } from "bun";

export { spawnSync } from "bun";
export * from "bun";
export const lazy = import("bun");
export { bunApi, bunDefault, spawn };
