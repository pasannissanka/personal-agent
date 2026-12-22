// expect: lint/style/noRestrictedGlobals
// launcher/ is exempt from the Bun ban, not from C-15.
export const minted = new Function("return 1");
