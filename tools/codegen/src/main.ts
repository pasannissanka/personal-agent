// pnpm specs:gen -> writes specs/dist from @hn/spec-schema. `--check` reports drift without writing.
import { fileURLToPath } from "node:url";
import { specs } from "@hn/spec-schema";
import { diffDist, renderSpecs, writeDist } from "./index.ts";

const dist = fileURLToPath(new URL("../../../specs/dist/", import.meta.url));
const rendered = renderSpecs(specs);

if (process.argv.includes("--check")) {
  const { missing, changed, stale } = diffDist(dist, rendered);
  const drift = [
    ...missing.map((f) => `missing ${f}`),
    ...changed.map((f) => `changed ${f}`),
    ...stale.map((f) => `stale ${f}`),
  ];
  for (const line of drift) console.error(`specs:gen --check: ${line}`);
  process.exit(drift.length ? 1 : 0);
}

const { written, removed } = writeDist(dist, rendered);
console.log(
  `specs:gen: ${rendered.size} specs, ${written.length} written, ${removed.length} removed`,
);
