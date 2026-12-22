// expect: none
// Control: the launcher may spawn with Bun in any form (C-06).
import { $ } from "bun";

const { spawnSync } = Bun;
export const shell = $`true`;
export const sync = spawnSync(["true"]);
export const viaIndex = Bun["spawn"];
