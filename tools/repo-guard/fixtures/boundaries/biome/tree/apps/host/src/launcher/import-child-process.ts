// expect: none
// Control: the launcher may import child_process (C-06).
import { spawn } from "node:child_process";

export const child = spawn("true");
