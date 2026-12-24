// expect: lint/style/noRestrictedGlobals
// No runtime-minted code in @hn/llm (C-15).
export const minted = new Function("return 1");
