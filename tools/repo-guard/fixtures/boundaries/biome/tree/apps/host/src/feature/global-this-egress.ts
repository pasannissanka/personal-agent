// expect: plugin/host-global-egress
// noRestrictedGlobals does not see network globals read off the global object (C-03).
export const response = globalThis.fetch("https://example.test/");
export const socket = new global.WebSocket("wss://example.test/");
export const xhr = new self.XMLHttpRequest();
export const events = globalThis?.EventSource;
