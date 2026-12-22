// expect: none
// Control: the launcher may import spawn from bare "bun" (C-06).
import { spawn } from "bun";

export const child = spawn(["true"]);
