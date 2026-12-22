// expect: plugin/bun-spawn
// The agentd host socket may use the Bun global, but agentd never spawns (C-06).
export const child = Bun.spawn(["true"]);
