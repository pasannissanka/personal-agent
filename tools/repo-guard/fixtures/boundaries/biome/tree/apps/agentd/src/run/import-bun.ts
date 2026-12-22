// expect: lint/style/noRestrictedImports, plugin/bun-spawn
// agentd never spawns (C-06) and the runtime zone bans the Bun global (C-01, C-03); importing bare
// "bun" would bypass both, and depcruise only matches bun:sqlite / bun:ffi in the runtime zone.
import { spawn } from "bun";

export const child = spawn(["true"]);
