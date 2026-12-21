// spec-lint: lints specs/dist and specs/fixtures from the repository root; run by `pnpm specs:check`.
import { fileURLToPath } from "node:url";
import { runCli } from "./index.ts";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const { code, out } = runCli(process.argv.slice(2), root);
for (const line of out) (code === 0 ? console.log : console.error)(line);
process.exit(code);
