// expect: lint/style/noRestrictedGlobals
// vault/ is exempt from the Bun ban, not from C-15.
export const minted = new Function("return 1");
