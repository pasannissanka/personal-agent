// expect: plugin/host-global-egress
// launcher/ may use Bun, not the network: globalThis.fetch stays in egress/ (C-03).
export const response = globalThis.fetch("https://example.test/");
