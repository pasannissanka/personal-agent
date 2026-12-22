// expect: plugin/global-object
// egress/ may use fetch, but not launder the global object: write `fetch` or `globalThis.fetch`.
const { fetch: pull } = globalThis;
export { pull };
