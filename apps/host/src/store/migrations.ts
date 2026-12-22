import { createHash } from "node:crypto";
import { StoreError } from "./errors";
import type { Store } from "./sqlite";

export interface Migration {
  /** 1, 2, 3 and so on, with no gaps. */
  version: number;
  name: string;
  /** One expand-only statement each. Never edit a released migration: add a new one. */
  statements: readonly string[];
}

/** WS02-P1-03 adds the first one. */
export const MIGRATIONS: readonly Migration[] = [];

/** Expand-only: nothing existing is dropped, renamed or tightened (C-17). */
const EXPANDS =
  /^\s*(?:create\s+(?:virtual\s+)?table|create\s+(?:unique\s+)?index|alter\s+table\s+(?:\w+|"\w+")\s+add(?!\s+(?:constraint|check)\b))\s/i;
/** Comments are refused because SQLite reads them as white space, which would let a DROP pass the pattern above. */
const COMMENT_OR_SECOND_STATEMENT = /--|\/\*|;\s*\S/;

function validate(migrations: readonly Migration[]): void {
  migrations.forEach((m, i) => {
    if (m.version !== i + 1) {
      throw new StoreError("store.invalid_migration", `expected version ${i + 1}: ${m.name}`);
    }
    for (const sql of m.statements) {
      if (!EXPANDS.test(sql) || COMMENT_OR_SECOND_STATEMENT.test(sql)) {
        const detail = `version ${m.version} (${m.name}) must hold single expand-only statements`;
        throw new StoreError("store.invalid_migration", detail);
      }
    }
  });
}

const digest = (m: Migration) =>
  createHash("sha256").update(JSON.stringify(m.statements)).digest("hex");

/** Applies the pending migrations, all or none. */
export function migrate(store: Store, migrations: readonly Migration[]): void {
  validate(migrations);
  store.transaction(() => {
    store.run(
      "CREATE TABLE IF NOT EXISTS schema_migration (version INTEGER PRIMARY KEY, name TEXT NOT NULL, sha256 TEXT NOT NULL) STRICT",
    );
    const applied = store.all("SELECT version, sha256 FROM schema_migration ORDER BY version");
    if (applied.length > migrations.length) {
      const detail = `the database has version ${applied.length}, this build knows ${migrations.length}`;
      throw new StoreError("store.schema_newer", detail);
    }
    migrations.forEach((m, i) => {
      const before = applied[i];
      if (before) {
        if (before.version === m.version && before.sha256 === digest(m)) return;
        const detail = `version ${m.version} (${m.name}) differs from the one applied`;
        throw new StoreError("store.migration_changed", detail);
      }
      for (const sql of m.statements) store.run(sql);
      store.run("INSERT INTO schema_migration VALUES (?, ?, ?)", m.version, m.name, digest(m));
    });
  });
}
