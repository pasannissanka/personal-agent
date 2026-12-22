// expect: plugin/bun-spawn
// egress/ may use the Bun global, not spawn with it (C-06).
export const child = Bun.spawn(["true"]);
export const sync = Bun.spawnSync(["true"]);
export const shell = Bun.$`true`;
