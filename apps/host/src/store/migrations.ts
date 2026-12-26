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

export const MIGRATIONS: readonly Migration[] = [
  {
    version: 1,
    name: "event log and entities",
    statements: [
      // seq stays within the integers that a JavaScript number holds.
      "CREATE TABLE event (seq INTEGER PRIMARY KEY CHECK (seq BETWEEN 1 AND 9007199254740991), id TEXT NOT NULL UNIQUE, body TEXT NOT NULL) STRICT",
      // A NULL body marks a deleted entity, whose id is never used again.
      "CREATE TABLE entity (type TEXT NOT NULL, id TEXT NOT NULL, body TEXT, PRIMARY KEY (type, id)) STRICT",
    ],
  },
  {
    version: 2,
    name: "vault",
    // Only src/vault reads or writes it. Not state: replay leaves it alone (ADR-0037).
    statements: ["CREATE TABLE vault (ref TEXT PRIMARY KEY, sealed BLOB NOT NULL) STRICT"],
  },
  {
    version: 3,
    name: "registry",
    statements: [
      // pack is empty for an object without one, because SQLite treats NULLs as different in a UNIQUE key.
      "CREATE TABLE registry_object (ref TEXT PRIMARY KEY NOT NULL, kind TEXT NOT NULL, pack TEXT NOT NULL, id TEXT NOT NULL, version TEXT NOT NULL, author TEXT NOT NULL, state TEXT NOT NULL, object TEXT NOT NULL, UNIQUE (kind, pack, id, author, version)) STRICT",
      "CREATE INDEX registry_object_pack ON registry_object (pack, state)",
      // At most one active version of each object (ADR-0038).
      "CREATE UNIQUE INDEX registry_object_active ON registry_object (kind, pack, id) WHERE state = 'active'",
    ],
  },
  {
    version: 4,
    name: "approvals",
    statements: [
      // `call` is the tool, risk and arguments as canonical JSON (ADR-0039).
      "CREATE TABLE approval (id TEXT PRIMARY KEY NOT NULL, run_id TEXT NOT NULL, call_hash TEXT NOT NULL, state TEXT NOT NULL, call TEXT NOT NULL) STRICT",
      "CREATE INDEX approval_pending ON approval (id) WHERE state = 'pending'",
    ],
  },
  {
    version: 5,
    name: "schedules",
    statements: [
      // `timing` is canonical JSON, next_at is in epoch milliseconds (ADR-0040).
      "CREATE TABLE schedule (id TEXT PRIMARY KEY NOT NULL, name TEXT NOT NULL UNIQUE, timing TEXT NOT NULL, next_at INTEGER NOT NULL) STRICT",
    ],
  },
  {
    version: 6,
    name: "egress log",
    statements: [
      // Written before the request is sent. The last three follow when it is over; without an outcome it is still open,
      // or hostd stopped first. Only src/egress uses it (C-03).
      "CREATE TABLE egress_log (seq INTEGER PRIMARY KEY, at INTEGER NOT NULL, run_id TEXT NOT NULL, route TEXT NOT NULL, host TEXT NOT NULL, bytes_out INTEGER NOT NULL, outcome TEXT, status INTEGER, bytes_in INTEGER) STRICT",
    ],
  },
  {
    version: 7,
    name: "runs and memory",
    statements: [
      // `scope` is canonical JSON, `delivered` a JSON array of approval ids (ADR-0043).
      "CREATE TABLE run (id TEXT PRIMARY KEY NOT NULL, parent_id TEXT, agent TEXT NOT NULL, tier TEXT NOT NULL, scope TEXT NOT NULL, turns INTEGER NOT NULL, spent REAL NOT NULL, mark TEXT NOT NULL, untrusted INTEGER NOT NULL, state TEXT NOT NULL, delivered TEXT NOT NULL) STRICT",
      "CREATE INDEX run_open ON run (id) WHERE state <> 'ended'",
      // Not state: replay leaves it alone, and it goes when the run ends (ADR-0034).
      "CREATE TABLE run_state (run_id TEXT PRIMARY KEY NOT NULL, state TEXT NOT NULL) STRICT",
      "CREATE INDEX approval_run ON approval (run_id)",
      // An empty owner is global memory.
      "CREATE TABLE memory_entry (id TEXT PRIMARY KEY NOT NULL, owner TEXT NOT NULL, state TEXT NOT NULL, text TEXT NOT NULL, data_class TEXT NOT NULL) STRICT",
    ],
  },
  {
    version: 8,
    name: "definition of a run",
    // A content hash. NULL for a run from before, which then matches no definition (ADR-0044).
    statements: ["ALTER TABLE run ADD COLUMN definition TEXT"],
  },
  {
    version: 9,
    name: "cost of model requests",
    statements: [
      // USD, NULL for what is not metered. The start of the 8-hour window, NULL for what is not paid (ADR-0047).
      "ALTER TABLE egress_log ADD COLUMN cost REAL",
      "ALTER TABLE egress_log ADD COLUMN window_start INTEGER",
      "CREATE INDEX egress_log_window ON egress_log (window_start)",
      "CREATE INDEX egress_log_at ON egress_log (at)",
    ],
  },
];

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
