// expect: lint/style/noRestrictedGlobals
// egress/ is exempt from the network globals, not from C-15.
export const minted = new Function("return 1");
