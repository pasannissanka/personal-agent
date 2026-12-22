// expect: none
// Control: the launcher may use Bun, and spawn with it, through the global object too (C-06).
export const child = globalThis.Bun.spawn(["true"]);
