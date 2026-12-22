// expect: lint/style/noRestrictedGlobals
export const child = Bun.spawn(["true"]);
