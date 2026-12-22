// expect: none
// Control: the egress gateway may use network globals and Bun.
export const response = fetch("https://example.test/");
export const socket = new WebSocket("wss://example.test/");
export const listener = Bun.listen;
