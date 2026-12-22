// expect: plugin/bun-spawn
// The llm transport may use the Bun global, not spawn with it (C-06).
export const child = Bun.spawnSync(["true"]);
