// expect: none
// Control: store/ keeps its Bun exemption when Bun is read off the global object.
export const file = globalThis.Bun.file("store.fixture");
