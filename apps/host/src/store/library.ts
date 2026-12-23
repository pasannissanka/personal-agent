import { dlopen, FFIType as T } from "bun:ffi";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { StoreError } from "./errors";

const FILE = "hnsqlite.native";

const bind = (path: string) =>
  dlopen(path, {
    sqlite3_open_v2: { args: [T.ptr, T.ptr, T.i32, T.ptr], returns: T.i32 },
    sqlite3_close_v2: { args: [T.ptr], returns: T.i32 },
    sqlite3_extended_result_codes: { args: [T.ptr, T.i32], returns: T.i32 },
    sqlite3_get_autocommit: { args: [T.ptr], returns: T.i32 },
    sqlite3_key: { args: [T.ptr, T.ptr, T.i32], returns: T.i32 },
    sqlite3_errmsg: { args: [T.ptr], returns: T.ptr },
    sqlite3_prepare_v2: { args: [T.ptr, T.ptr, T.i32, T.ptr, T.ptr], returns: T.i32 },
    sqlite3_step: { args: [T.ptr], returns: T.i32 },
    sqlite3_finalize: { args: [T.ptr], returns: T.i32 },
    sqlite3_bind_parameter_count: { args: [T.ptr], returns: T.i32 },
    sqlite3_bind_null: { args: [T.ptr, T.i32], returns: T.i32 },
    sqlite3_bind_int64: { args: [T.ptr, T.i32, T.i64], returns: T.i32 },
    sqlite3_bind_double: { args: [T.ptr, T.i32, T.f64], returns: T.i32 },
    sqlite3_bind_text: { args: [T.ptr, T.i32, T.ptr, T.i32, T.i64], returns: T.i32 },
    sqlite3_bind_blob: { args: [T.ptr, T.i32, T.ptr, T.i32, T.i64], returns: T.i32 },
    sqlite3_bind_zeroblob: { args: [T.ptr, T.i32, T.i32], returns: T.i32 },
    sqlite3_column_count: { args: [T.ptr], returns: T.i32 },
    sqlite3_column_name: { args: [T.ptr, T.i32], returns: T.ptr },
    sqlite3_column_type: { args: [T.ptr, T.i32], returns: T.i32 },
    sqlite3_column_int64: { args: [T.ptr, T.i32], returns: T.i64 },
    sqlite3_column_double: { args: [T.ptr, T.i32], returns: T.f64 },
    sqlite3_column_text: { args: [T.ptr, T.i32], returns: T.ptr },
    sqlite3_column_blob: { args: [T.ptr, T.i32], returns: T.ptr },
    sqlite3_column_bytes: { args: [T.ptr, T.i32], returns: T.i32 },
  }).symbols;

export type Sqlite = ReturnType<typeof bind>;

async function load(): Promise<Sqlite> {
  const embedded = Bun.embeddedFiles.find((f) => "name" in f && f.name === FILE);
  try {
    if (!embedded) return bind(join(import.meta.dir, "native", "dist", FILE));
    // Compiled binary: the loader needs a real file. mkdtemp gives a new directory only this user can write to.
    const dir = mkdtempSync(join(tmpdir(), "hostd-"));
    const path = join(dir, FILE);
    writeFileSync(path, new Uint8Array(await embedded.arrayBuffer()), { mode: 0o600, flag: "wx" });
    const sqlite = bind(path);
    // Windows cannot delete a loaded DLL (ADR-0033).
    if (process.platform !== "win32") rmSync(dir, { recursive: true });
    return sqlite;
  } catch (e) {
    throw new StoreError(
      "store.library_unusable",
      `cannot load ${FILE}; in a checkout run \`pnpm --filter @hn/host native\` (${e})`,
    );
  }
}

let loaded: Promise<Sqlite> | undefined;
export const loadSqlite = (): Promise<Sqlite> => {
  loaded ??= load();
  return loaded;
};
