// schema-compat <old.schema.json> <new.schema.json>: prints the fields added and removed between two versions.
import { readFileSync } from "node:fs";
import { runCli } from "./index.ts";

const { code, out } = runCli(process.argv.slice(2), (path) =>
  JSON.parse(readFileSync(path, "utf8")),
);
for (const line of out) (code === 0 ? console.log : console.error)(line);
process.exit(code);
