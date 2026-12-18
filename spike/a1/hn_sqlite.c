/* P0-SPK-a1 throwaway: one shared SQLite with SQLCipher-compatible encryption (sqlite3mc) and FTS5.
   sqlite-vec is a separate translation unit (its u64 typedef clashes with SQLite's on LP64) linked into the
   same library, and registered as an auto-extension on every connection. */
#include "sqlite3mc_amalgamation.c"

int sqlite3_vec_init(sqlite3 *db, char **pzErrMsg, const sqlite3_api_routines *pApi);

int hn_extra_init(const char *unused) {
  (void)unused;
  return sqlite3_auto_extension((void (*)(void))sqlite3_vec_init);
}
