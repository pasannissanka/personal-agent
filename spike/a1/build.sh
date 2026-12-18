#!/usr/bin/env bash
# Builds dist/hnsqlite.native (a shared library) for the host platform with gcc/clang.
# Windows CI with MSVC uses build-msvc.cmd instead.
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p dist
CC="${CC:-$(command -v cc || command -v gcc || command -v clang)}"
case "$(uname -s)" in
  Darwin) SHARED=(-dynamiclib) ;;
  Linux) SHARED=(-shared -fPIC) ;;
  MINGW*|MSYS*|CYGWIN*) SHARED=(-shared -static-libgcc) ;;
  *) echo "unknown OS" >&2; exit 1 ;;
esac
"$CC" -O2 "${SHARED[@]}" \
  -Ivendor/sqlite3mc -Ivendor \
  -DSQLITE_ENABLE_FTS5 -DSQLITE_THREADSAFE=1 -DSQLITE_VEC_STATIC \
  -DSQLITE_EXTRA_INIT=hn_extra_init \
  -DSQLITE_CORE hn_sqlite.c vendor/sqlite-vec.c -o dist/hnsqlite.native -lm
echo "built dist/hnsqlite.native ($(wc -c < dist/hnsqlite.native) bytes)"
