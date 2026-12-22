// expect: plugin/global-object
// Each line reaches fetch, WebSocket or Bun without a `globalThis.<name>` the other rules can see.
const { fetch: pull } = globalThis;
const alias = globalThis;
export const viaIndex = globalThis["fetch"];
export const viaCast = (globalThis as unknown as { WebSocket: unknown }).WebSocket;
export const viaSelf = globalThis.self.fetch;
export const viaShorthand = { globalThis };
export const viaReflect = Reflect.get(global, "Bun");
export { alias, pull };
