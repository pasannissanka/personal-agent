/* P0-SPK-a1 throwaway: one shared SQLite with SQLCipher-compatible encryption (sqlite3mc),
   FTS5, and sqlite-vec registered as an auto-extension on every connection. */
#include "sqlite3mc_amalgamation.c"
#include "sqlite-vec.c"

int hn_extra_init(const char *unused) {
  (void)unused;
  return sqlite3_auto_extension((void (*)(void))sqlite3_vec_init);
}
