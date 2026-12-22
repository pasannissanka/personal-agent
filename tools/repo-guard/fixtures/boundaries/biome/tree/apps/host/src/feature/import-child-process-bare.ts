// expect: lint/style/noRestrictedImports
import { spawn } from "child_process";

export const child = spawn("true");
