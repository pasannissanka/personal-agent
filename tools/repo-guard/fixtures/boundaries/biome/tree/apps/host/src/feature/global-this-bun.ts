// expect: plugin/host-global-bun
// noRestrictedGlobals does not see Bun read off the global object (C-01, C-03, C-06).
export const file = globalThis.Bun.file("feature.fixture");
export const version = global.Bun.version;
