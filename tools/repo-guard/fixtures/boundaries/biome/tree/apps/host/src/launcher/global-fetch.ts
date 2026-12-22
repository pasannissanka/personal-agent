// expect: lint/style/noRestrictedGlobals
// C-03: network globals are used only in egress/. The launcher is exempt for Bun (C-06), not for fetch.
export const response = fetch("https://example.test/");
