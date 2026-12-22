// expect: plugin/bun-spawn
// vault/ may use the Bun global, not spawn with it (C-06).
export const child = Bun.spawnSync(["true"]);
export const editor = Bun.openInEditor("vault.fixture");
