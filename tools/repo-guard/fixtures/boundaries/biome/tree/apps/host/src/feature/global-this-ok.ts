// expect: none
// Control: `globalThis.<name>` for anything but the banned globals is fine.
// c-ids: C-03
export const timer = globalThis.setTimeout;
export const random = globalThis.crypto.randomUUID();
