// Changes this checkout into the next version, whose update of the database fails its check after the new tables are
// there (ADR-0048). For the test of going back, on a machine that is thrown away; the bundle is built afterwards.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

if (process.env.GITHUB_WORKFLOW !== "nightly") {
  throw new Error("only in the nightly workflow: it changes the source of hostd");
}
const host = join(import.meta.dirname, "../../host");

/** Fails when there is not exactly one such place, so that no working version passes for a failing one. */
function change(file: string, from: string | RegExp, to: (found: string) => string) {
  const path = join(host, file);
  const text = readFileSync(path, "utf8");
  const found = text.match(new RegExp(from, "gm")) ?? [];
  if (found.length !== 1) throw new Error(`${file}: ${found.length} places to change`);
  writeFileSync(path, text.replace(from, to));
}

const { version } = JSON.parse(readFileSync(join(host, "package.json"), "utf8"));
const [major, minor, patch] = version.split("-")[0].split(".").map(Number);
const next = `${major}.${minor}.${patch + 1}`;
change("package.json", /"version": "[^"]+"/, () => `"version": "${next}"`);

const migrations = "src/store/migrations.ts";
const count = readFileSync(join(host, migrations), "utf8").match(/^ {4}version: \d+,$/gm)?.length;
change(migrations, /^\];$/m, () => {
  const table = "CREATE TABLE forced_rollback (id INTEGER PRIMARY KEY) STRICT";
  return `  { version: ${(count ?? 0) + 1}, name: "forced rollback", statements: ["${table}"] },\n];`;
});
change(
  "src/store/self-test.ts",
  /^export function checkDatabase\(store: Store\): void \{$/m,
  (found) =>
    `${found}\n  if (store) throw new StoreError("store.database_damaged", "a forced rollback");`,
);
console.log(next);
