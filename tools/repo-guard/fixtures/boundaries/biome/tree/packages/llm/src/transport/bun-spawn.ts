// expect: plugin/bun-spawn, lint/style/noRestrictedGlobals
// Neither the Bun global nor spawning with it is allowed in @hn/llm (C-03, C-06).
export const child = Bun.spawnSync(["true"]);
