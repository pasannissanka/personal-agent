// expect: none
// Control: packages/llm/src/transport (host /llm proxy client) is exempt from the runtime globals ban.
export const response = fetch("https://example.test/");
export const socket = new WebSocket("wss://example.test/");
export const connect = Bun.connect;
