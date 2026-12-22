// expect: none
// Control: egress/ may use Bun APIs other than spawn, and test for Bun.
// c-ids: C-06
export const hasBun = typeof Bun !== "undefined";
export const file = Bun.file("egress.fixture");
