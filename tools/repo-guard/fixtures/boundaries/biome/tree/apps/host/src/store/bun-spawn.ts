// expect: plugin/bun-spawn
// store/ may use the Bun global, not spawn with it (C-06).
export const child = Bun.spawn(["true"]);
