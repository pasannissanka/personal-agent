// expect: lint/style/noRestrictedImports, plugin/bun-spawn
// Bun.spawn via an import of bare "bun": not a global (noRestrictedGlobals misses it) and not in
// C-06 SPAWN_MODULES, so Biome noRestrictedImports must ban "bun" outside launcher/.
import { spawn } from "bun";

export const child = spawn(["true"]);
