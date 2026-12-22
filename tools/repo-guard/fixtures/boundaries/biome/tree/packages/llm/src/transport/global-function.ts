// expect: lint/style/noRestrictedGlobals
// The llm transport is exempt from the runtime network globals, not from C-15.
export const minted = new Function("return 1");
