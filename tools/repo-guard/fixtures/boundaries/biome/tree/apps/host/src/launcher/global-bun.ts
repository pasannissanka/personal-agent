// expect: none
// Control: the launcher spawns children (through hn-jail) and may use Bun.spawn (C-06).
export const child = Bun.spawn(["true"]);
