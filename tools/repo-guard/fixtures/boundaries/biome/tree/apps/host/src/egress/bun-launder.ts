// expect: plugin/bun-spawn
// Destructuring, indexing or aliasing Bun would hide Bun.spawn from the plugin (C-06).
const { spawn } = Bun;
const alias = global.Bun;
export const viaIndex = Bun["spawnSync"];
export const viaGlobal = globalThis.Bun.spawn(["true"]);
export { alias, spawn };
