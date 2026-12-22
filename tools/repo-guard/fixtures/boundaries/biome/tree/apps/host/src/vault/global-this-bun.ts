// expect: none
// Control: vault/ keeps its Bun exemption when Bun is read off the global object.
export const file = globalThis.Bun.file("vault.fixture");
