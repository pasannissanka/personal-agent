// pnpm specs:gen -> writes specs/dist from @hn/spec-schema, then crates/hn-specs/src/generated from specs/dist
// (hn-specs-gen, typify), packs/core as JSON for the host (ADR-0016), and the day planner as a file for `hn agents add`. `--check` reports drift without writing.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { specs } from "@hn/spec-schema";
import { readPack, renderAgentFile, renderCorePack } from "./core-pack.ts";
import { diffDist, type RunCommand, renderSpecs, runRustGen, writeDist } from "./index.ts";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const dist = fileURLToPath(new URL("../../../specs/dist/", import.meta.url));
const rendered = renderSpecs(specs);
const dayPlanner = "specs/fixtures/packs/day-planner";
const compiled = [
  ["apps/host/src/registry/core-pack.json", renderCorePack(readPack(`${root}packs/core`))],
  [
    `${dayPlanner}/day-planner.agent.json`,
    renderAgentFile(readPack(`${root}${dayPlanner}`), "day-planner"),
  ],
] as const;
const outdated = compiled.filter(
  ([file, text]) => !existsSync(root + file) || readFileSync(root + file, "utf8") !== text,
);
const check = process.argv.includes("--check");
const run: RunCommand = (cmd, args, opts) =>
  spawnSync(cmd, args, { cwd: opts.cwd, stdio: "inherit" }).status;

if (check) {
  const { missing, changed, stale } = diffDist(dist, rendered);
  const drift = [
    ...missing.map((f) => `missing ${f}`),
    ...changed.map((f) => `changed ${f}`),
    ...stale.map((f) => `stale ${f}`),
    ...outdated.map(([file]) => `changed ${file}`),
  ];
  for (const line of drift) console.error(`specs:gen --check: ${line}`);
  const rust = runRustGen({ root, check }, run);
  process.exit(drift.length || rust !== 0 ? 1 : 0);
}

for (const [file, text] of outdated) writeFileSync(root + file, text);
const { written, removed } = writeDist(dist, rendered);
console.log(
  `specs:gen: ${rendered.size} specs, ${written.length} written, ${removed.length} removed`,
);
const rust = runRustGen({ root, check }, run);
if (rust !== 0) {
  console.error(`specs:gen: hn-specs-gen exited ${rust}`);
  process.exit(rust);
}
