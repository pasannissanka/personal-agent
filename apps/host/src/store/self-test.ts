import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { redact } from "@hn/log";
import { StoreError } from "./errors";
import { connector } from "./open";
import type { Store } from "./sqlite";

const vector = (...v: number[]) => new Uint8Array(new Float32Array(v).buffer);

function check(ok: boolean, what: string): void {
  if (!ok) throw new StoreError("store.library_unusable", `self-test: ${what}`);
}

/** Proves encryption, FTS5 and sqlite-vec in this binary, on a throwaway database. */
export async function selfTest(): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "hostd-self-test-"));
  const open = async (key: Uint8Array) =>
    (await connector(join(dir, "self-test.db"), { databaseKey: async () => redact(key) }))();
  try {
    const key = randomBytes(32);
    const store = await open(key);
    try {
      store.run("CREATE VIRTUAL TABLE note USING fts5(body)");
      store.run("CREATE VIRTUAL TABLE embedding USING vec0(v float[3])");
      store.run("INSERT INTO note(rowid, body) VALUES (1, 'gym'), (2, 'dentist')");
      const note = store.get("SELECT rowid FROM note WHERE note MATCH ?", "dentist");
      check(note?.rowid === 2, "FTS5");
      store.run("INSERT INTO embedding(rowid, v) VALUES (1, ?)", vector(1, 0, 0));
      store.run("INSERT INTO embedding(rowid, v) VALUES (2, ?)", vector(0, 1, 0));
      const nearest = store.get(
        "SELECT rowid FROM embedding WHERE v MATCH ? ORDER BY distance LIMIT 1",
        vector(0, 0.9, 0.1),
      );
      check(nearest?.rowid === 2, "sqlite-vec");
    } finally {
      store.close();
    }
    const refused = await open(randomBytes(32)).then(
      (s) => {
        s.close();
        return false;
      },
      (e) => e instanceof StoreError && e.code === "store.key_rejected",
    );
    check(refused, "a wrong key was not refused");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Reads the whole database: its structure, its indexes and its foreign keys. */
export function checkDatabase(store: Store): void {
  const damage = store.get("PRAGMA integrity_check(1)");
  if (damage?.integrity_check !== "ok" || store.get("PRAGMA foreign_key_check")) {
    throw new StoreError("store.database_damaged", "self-test: the database is not consistent");
  }
}
