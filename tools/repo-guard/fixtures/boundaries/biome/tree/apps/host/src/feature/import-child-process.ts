// expect: lint/style/noRestrictedImports
import { spawn } from "node:child_process";

export const child = spawn("true");
