// expect: plugin/bun-spawn
// Bun.spawn is banned everywhere outside launcher/, repo tooling included (C-06).
export const child = Bun.spawn(["true"]);
