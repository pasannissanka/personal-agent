/**
 * The two versions of a small schema, and a program that updates a database and stops dead at a step:
 * `bun upgrade.ts <database> <step to die at> [step to fail at]`. It prints each step it reaches.
 */
import { writeSync } from "node:fs";
import { redact } from "@hn/log";
import { openStore } from "../index";
import type { Migration } from "../migrations";

export const OLD: readonly Migration[] = [
  {
    version: 1,
    name: "old",
    statements: [
      "CREATE TABLE a (id INTEGER PRIMARY KEY, v TEXT)",
      "CREATE TABLE child (a_id INTEGER REFERENCES a (id))",
    ],
  },
];
export const NEW: readonly Migration[] = [
  ...OLD,
  {
    version: 2,
    name: "new",
    statements: ["CREATE INDEX a_v ON a (v)", "CREATE TABLE b (id INTEGER PRIMARY KEY)"],
  },
];
export const platform = { databaseKey: async () => redact(new Uint8Array(32).fill(7)) };

if (import.meta.main) {
  const [path = "", dieAt, failAt] = process.argv.slice(2);
  await openStore({
    path,
    platform,
    migrations: NEW,
    onStep: (step) => {
      writeSync(1, `${step}\n`);
      if (step === dieAt) process.kill(process.pid, "SIGKILL");
      if (step === failAt) throw new Error("injected failure");
    },
  }).catch(() => process.exit(3));
}
