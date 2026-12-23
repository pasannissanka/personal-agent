/* The host's one SQLite (ADR-0033): SQLite3 Multiple Ciphers with FTS5, plus sqlite-vec and the guard below on
   every connection. sqlite-vec is its own translation unit because its integer typedefs clash with SQLite's. */
#include "sqlite3mc_amalgamation.c"

int sqlite3_vec_init(sqlite3 *db, char **pzErrMsg, const sqlite3_api_routines *pApi);

/* C-01: once open, no SQL can write plaintext. Refuses attached files (also VACUUM INTO) and changing the key.
   SQLite asks after parsing, so comments, case and schema names cannot hide a statement. */
static int hn_authorize(void *unused, int action, const char *arg, const char *value, const char *schema,
                        const char *trigger) {
  static const char *const key_pragmas[] = {"key", "rekey", "hexkey", "hexrekey", "textkey", "textrekey"};
  size_t i;
  (void)unused, (void)value, (void)schema, (void)trigger;
  if (action == SQLITE_ATTACH) return arg && arg[0] == 0 ? SQLITE_OK : SQLITE_DENY; /* VACUUM attaches '' */
  if (action == SQLITE_PRAGMA) {
    for (i = 0; i < sizeof key_pragmas / sizeof *key_pragmas; i++) {
      if (sqlite3_stricmp(arg, key_pragmas[i]) == 0) return SQLITE_DENY;
    }
  }
  return SQLITE_OK;
}

static int hn_guard_init(sqlite3 *db, char **error, const sqlite3_api_routines *api) {
  (void)error, (void)api;
  return sqlite3_set_authorizer(db, hn_authorize, 0);
}

int hn_extra_init(const char *unused) {
  int rc = sqlite3_auto_extension((void (*)(void))sqlite3_vec_init);
  (void)unused;
  return rc == SQLITE_OK ? sqlite3_auto_extension((void (*)(void))hn_guard_init) : rc;
}
