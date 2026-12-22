// expect: none
// Control: egress/ keeps its exemptions when the globals are read off the global object.
export const response = globalThis.fetch("https://example.test/");
export const socket = new global.WebSocket("wss://example.test/");
export const file = globalThis.Bun.file("egress.fixture");
