// P0-SPK-a1 throwaway. Compiled with `bun build --compile`; prints one JSON result.
// bun:sqlite ignores Database.setCustomSQLite off macOS, so this drives an embedded SQLite
// (sqlite3mc + FTS5 + sqlite-vec) through bun:ffi on every platform.

import { CString, dlopen, FFIType, ptr } from "bun:ffi";
import { Database } from "bun:sqlite";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import embeddedLib from "./dist/hnsqlite.native" with { type: "file" };

const ROWS = 10_000;
const DIM = 384;
type Step = { ok: boolean; ms: number; detail?: unknown };
const steps: Record<string, Step> = {};
const result: Record<string, unknown> = {
  platform: `${process.platform}-${process.arch}`,
  bun: Bun.version,
  steps,
};

function step<T>(name: string, fn: () => T): T {
  const t = performance.now();
  try {
    const out = fn();
    steps[name] = { ok: true, ms: +(performance.now() - t).toFixed(1), detail: out };
    return out;
  } catch (e) {
    steps[name] = { ok: false, ms: +(performance.now() - t).toFixed(1), detail: String(e) };
    throw e;
  }
}

function bunSqliteProbe(mode: string, customLib: string) {
  // R1: what built-in bun:sqlite does, in a fresh process per mode (SQLite binds once per process).
  if (mode === "custom") Database.setCustomSQLite(customLib);
  const db = new Database(":memory:");
  const sqlite = (db.query("select sqlite_version() v").get() as { v: string }).v;
  let loadExtension: string;
  try {
    // A missing file: "not found" means the API is enabled; "not authorized"/omitted means blocked.
    db.loadExtension(join(tmpdir(), "hn-spike-missing-extension"));
    loadExtension = "loaded?!";
  } catch (e) {
    loadExtension = String(e).trim();
  }
  db.close();
  return { mode, sqlite, customHonoured: sqlite === "3.54.1", loadExtension };
}

function r1(customLib: string) {
  const compiled = Bun.main.startsWith("/$bunfs") || Bun.main.startsWith("B:/~BUN");
  const self = compiled ? [process.execPath] : [process.execPath, Bun.main];
  return ["default", "custom"].map((mode) => {
    const p = Bun.spawnSync([...self], {
      env: { ...process.env, HN_SPIKE_PROBE: mode, HN_SPIKE_LIB: customLib },
    });
    const out = p.stdout.toString().trim();
    try {
      return JSON.parse(out);
    } catch {
      return {
        mode,
        exit: p.exitCode,
        stdout: out.slice(0, 300),
        stderr: p.stderr.toString().slice(0, 300),
      };
    }
  });
}

if (process.env.HN_SPIKE_PROBE) {
  let out: unknown;
  try {
    out = bunSqliteProbe(process.env.HN_SPIKE_PROBE, process.env.HN_SPIKE_LIB ?? "");
  } catch (e) {
    out = { mode: process.env.HN_SPIKE_PROBE, error: String(e) };
  }
  console.log(JSON.stringify(out));
  process.exit(0);
}

const T = FFIType;
function bind(path: string) {
  return dlopen(path, {
    sqlite3_open_v2: { args: [T.ptr, T.ptr, T.i32, T.ptr], returns: T.i32 },
    sqlite3_close_v2: { args: [T.ptr], returns: T.i32 },
    sqlite3_errmsg: { args: [T.ptr], returns: T.ptr },
    sqlite3_exec: { args: [T.ptr, T.ptr, T.ptr, T.ptr, T.ptr], returns: T.i32 },
    sqlite3_prepare_v2: { args: [T.ptr, T.ptr, T.i32, T.ptr, T.ptr], returns: T.i32 },
    sqlite3_step: { args: [T.ptr], returns: T.i32 },
    sqlite3_reset: { args: [T.ptr], returns: T.i32 },
    sqlite3_finalize: { args: [T.ptr], returns: T.i32 },
    sqlite3_bind_int64: { args: [T.ptr, T.i32, T.i64], returns: T.i32 },
    sqlite3_bind_text: { args: [T.ptr, T.i32, T.ptr, T.i32, T.i64], returns: T.i32 },
    sqlite3_bind_blob: { args: [T.ptr, T.i32, T.ptr, T.i32, T.i64], returns: T.i32 },
    sqlite3_column_count: { args: [T.ptr], returns: T.i32 },
    sqlite3_column_type: { args: [T.ptr, T.i32], returns: T.i32 },
    sqlite3_column_int64: { args: [T.ptr, T.i32], returns: T.i64 },
    sqlite3_column_double: { args: [T.ptr, T.i32], returns: T.f64 },
    sqlite3_column_text: { args: [T.ptr, T.i32], returns: T.ptr },
  }).symbols;
}

const SQLITE_ROW = 100;
const SQLITE_DONE = 101;
const TRANSIENT = -1n;
const cstr = (s: string) => Buffer.from(`${s}\0`, "utf8");

class Db {
  #h: number;
  constructor(
    private s: ReturnType<typeof bind>,
    file: string,
  ) {
    const out = new BigUint64Array(1);
    const rc = s.sqlite3_open_v2(cstr(file), ptr(out), 0x02 | 0x04 | 0x10000, null); // RW|CREATE|FULLMUTEX
    this.#h = Number(out[0]);
    if (rc !== 0) throw new Error(`open rc=${rc}`);
  }
  #err(rc: number, what: string): never {
    throw new Error(`${what}: rc=${rc} ${new CString(this.s.sqlite3_errmsg(this.#h) as never)}`);
  }
  exec(sql: string) {
    const rc = this.s.sqlite3_exec(this.#h, cstr(sql), null, null, null);
    if (rc !== 0) this.#err(rc, sql.slice(0, 60));
  }
  prepare(sql: string) {
    const out = new BigUint64Array(1);
    const rc = this.s.sqlite3_prepare_v2(this.#h, cstr(sql), -1, ptr(out), null);
    if (rc !== 0) this.#err(rc, sql.slice(0, 60));
    const st = Number(out[0]);
    const s = this.s;
    const self = this;
    return {
      run(...params: (number | string | Uint8Array)[]) {
        this.bind(params);
        const rc = s.sqlite3_step(st);
        s.sqlite3_reset(st);
        if (rc !== SQLITE_DONE && rc !== SQLITE_ROW) self.#err(rc, "step");
      },
      all(...params: (number | string | Uint8Array)[]) {
        this.bind(params);
        const rows: unknown[][] = [];
        for (;;) {
          const rc = s.sqlite3_step(st);
          if (rc === SQLITE_DONE) break;
          if (rc !== SQLITE_ROW) self.#err(rc, "step");
          const n = s.sqlite3_column_count(st);
          const row: unknown[] = [];
          for (let i = 0; i < n; i++) {
            const t = s.sqlite3_column_type(st, i);
            if (t === 1) row.push(Number(s.sqlite3_column_int64(st, i)));
            else if (t === 2) row.push(s.sqlite3_column_double(st, i));
            else if (t === 5) row.push(null);
            else row.push(new CString(s.sqlite3_column_text(st, i) as never).toString());
          }
          rows.push(row);
        }
        s.sqlite3_reset(st);
        return rows;
      },
      bind(params: (number | string | Uint8Array)[]) {
        params.forEach((p, i) => {
          if (typeof p === "number") s.sqlite3_bind_int64(st, i + 1, BigInt(p));
          else if (typeof p === "string") {
            const b = Buffer.from(p, "utf8");
            s.sqlite3_bind_text(st, i + 1, b, b.length, TRANSIENT);
          } else s.sqlite3_bind_blob(st, i + 1, p, p.byteLength, TRANSIENT);
        });
      },
      finalize: () => s.sqlite3_finalize(st),
    };
  }
  get(sql: string, ...params: (number | string | Uint8Array)[]) {
    const p = this.prepare(sql);
    try {
      return p.all(...params)[0];
    } finally {
      p.finalize();
    }
  }
  close() {
    this.s.sqlite3_close_v2(this.#h);
  }
}

function vec(seed: number): Uint8Array {
  let s = (seed * 2654435761 + 1) >>> 0;
  const v = new Float32Array(DIM);
  for (let i = 0; i < DIM; i++) {
    s = (Math.imul(s, 1103515245) + 12345) >>> 0;
    v[i] = s / 0xffffffff - 0.5;
  }
  return new Uint8Array(v.buffer);
}

// P0-SPK-a3: resident set size at each phase, in MB.
const rss: Record<string, number> = {};
const sampleRss = (label: string) => {
  Bun.gc(true);
  rss[label] = +(process.memoryUsage().rss / 2 ** 20).toFixed(1);
};
result.rssMB = rss;
sampleRss("idle_start");

const workDir = mkdtempSync(join(tmpdir(), "hn-spike-a1-"));
let exit = 0;
let libPath = "";
try {
  const key = process.env.HN_SPIKE_KEY;
  if (!key) throw new Error("HN_SPIKE_KEY is not set");

  const sym =
    step("load_embedded_sqlite", () => {
      const ext =
        process.platform === "win32" ? "dll" : process.platform === "darwin" ? "dylib" : "so";
      libPath = join(workDir, `hnsqlite.${ext}`);
      writeFileSync(libPath, readFileSync(embeddedLib));
      return { embedded: embeddedLib, extractedTo: libPath };
    }) && bind(libPath);

  const dbPath = join(workDir, "spike.db");
  const open = (k: string) => {
    const db = new Db(sym, dbPath);
    db.exec("pragma cipher = 'sqlcipher'; pragma legacy = 4;");
    db.exec(`pragma key = '${k.replaceAll("'", "''")}'`);
    return db;
  };

  let db = open(key);
  sampleRss("after_load_sqlite");
  step("open_encrypted", () => {
    const [v, vecV] = db.get("select sqlite_version(), vec_version()") as string[];
    const [cipher] = db.get("pragma cipher") as string[];
    const [legacy] = db.get("pragma legacy") as number[];
    if (cipher !== "sqlcipher") throw new Error(`cipher is ${cipher}`);
    return { sqlite: v, sqliteVec: vecV, cipher, legacy };
  });

  step("schema", () => {
    db.exec("create table mem(id integer primary key, body text not null)");
    db.exec("create virtual table mem_fts using fts5(body, content='mem', content_rowid='id')");
    db.exec(`create virtual table mem_vec using vec0(embedding float[${DIM}])`);
    return "ok";
  });

  step("insert_10k", () => {
    const ins = db.prepare("insert into mem(id, body) values (?, ?)");
    const fts = db.prepare("insert into mem_fts(rowid, body) values (?, ?)");
    const vins = db.prepare("insert into mem_vec(rowid, embedding) values (?, ?)");
    db.exec("begin");
    for (let i = 1; i <= ROWS; i++) {
      const body = `note ${i} ${i % 7 === 0 ? "groceries" : "errand"} ${i % 13 === 0 ? "dentist" : ""}`;
      ins.run(i, body);
      fts.run(i, body);
      vins.run(i, vec(i));
    }
    db.exec("commit");
    for (const p of [ins, fts, vins]) p.finalize();
    return ROWS;
  });
  db.close();

  step("file_is_encrypted", () => {
    const head = readFileSync(dbPath).subarray(0, 16).toString("latin1");
    if (head.startsWith("SQLite format 3")) throw new Error("plaintext SQLite header on disk");
    return "no plaintext header";
  });

  step("wrong_key_fails_closed", () => {
    const bad = open(`${key}-wrong`);
    try {
      bad.get("select count(*) from sqlite_master");
    } catch (e) {
      return String(e);
    } finally {
      bad.close();
    }
    throw new Error("wrong key opened the database");
  });

  db = open(key);
  sampleRss("after_insert_10k");
  step("read_10k", () => {
    const p = db.prepare("select id, body from mem order by id");
    const rows = p.all();
    p.finalize();
    if (rows.length !== ROWS || rows[ROWS - 1][0] !== ROWS)
      throw new Error(`read ${rows.length} rows`);
    return rows.length;
  });

  step("fts5_query", () => {
    const [n] = db.get(
      "select count(*) from mem_fts where mem_fts match 'groceries AND dentist'",
    ) as number[];
    const expected = Math.floor(ROWS / 91);
    if (n !== expected) throw new Error(`fts5 got ${n}, expected ${expected}`);
    return n;
  });

  step("knn_query", () => {
    const target = 4242;
    const p = db.prepare(
      "select rowid, distance from mem_vec where embedding match ? order by distance limit 5",
    );
    const hits = p.all(vec(target)) as [number, number][];
    p.finalize();
    if (hits[0]?.[0] !== target || hits[0][1] !== 0) throw new Error(JSON.stringify(hits));
    return hits;
  });
  db.close();

  if (process.env.HN_SPIKE_KEEP_DB) copyFileSync(dbPath, process.env.HN_SPIKE_KEEP_DB);
  if (process.argv.includes("--r1")) result.r1 = r1(libPath);
  sampleRss("after_queries");
  await Bun.sleep(1000);
  sampleRss("idle_after_10k");
  result.pass = Object.values(steps).every((s) => s.ok);
} catch (e) {
  result.pass = false;
  result.error = String(e);
  exit = 1;
} finally {
  try {
    rmSync(workDir, { recursive: true, force: true });
  } catch {
    // Windows keeps the loaded DLL locked until exit; the temp dir is disposable.
  }
}
console.log(JSON.stringify(result, null, 2));
process.exit(exit);
