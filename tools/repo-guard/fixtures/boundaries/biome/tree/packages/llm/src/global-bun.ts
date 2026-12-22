// expect: lint/style/noRestrictedGlobals, plugin/bun-spawn
export const child = Bun.spawn(["true"]);
