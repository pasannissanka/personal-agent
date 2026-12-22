// expect: none
// Control: apps/agentd/src/host-socket is the runtime zone's exemption for network globals and Bun.
export const response = fetch("https://example.test/");
export const socket = new WebSocket("wss://example.test/");
export const connect = Bun.connect;
