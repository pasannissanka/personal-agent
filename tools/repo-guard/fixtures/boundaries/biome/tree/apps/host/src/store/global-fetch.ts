// expect: lint/style/noRestrictedGlobals
// store/ may use Bun (C-06 exemption) but network globals stay in egress/ (C-03).
export const response = fetch("https://example.test/");
