#!/usr/bin/env bash
# Builds dist/hnsqlite.native, the SQLite library hostd embeds (ADR-0033). Needs bash, curl, unzip, tar and a C
# compiler (gcc or clang; MinGW on Windows). Sources are downloaded once and refused unless their SHA-256 matches.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"

# On Windows, `bash` can mean WSL, which would build a Linux library.
if [ -n "${WSL_DISTRO_NAME:-}" ] && [[ "$PWD" == /mnt/* ]]; then
  echo "run this from Git Bash, not WSL" >&2
  exit 1
fi

MC_URL="https://github.com/utelle/SQLite3MultipleCiphers/releases/download/v2.8.0/sqlite3mc-2.8.0-sqlite-3.54.1-amalgamation.zip"
MC_SHA="426d5f6c1800f6da21bb2f6b8c1ec8f7cd219b48bc4d54319859e5c345444c0f"
VEC_URL="https://github.com/asg017/sqlite-vec/releases/download/v0.1.9/sqlite-vec-0.1.9-amalgamation.tar.gz"
VEC_SHA="3acd67cb4aff080c7050926fd3cf8227905fe5b7ee3829d8ee5024ab1283cf61"

sha256() { if command -v sha256sum >/dev/null; then sha256sum; else shasum -a 256; fi | cut -d' ' -f1; }

# Up to date when nothing that shapes the library changed: this script, the C file and the platform.
stamp="$( { cat build.sh hn_sqlite.c; uname -sm; } | sha256)"
if [ -f dist/hnsqlite.native ] && [ "$(cat dist/stamp 2>/dev/null)" = "$stamp" ]; then
  echo "hnsqlite.native is up to date"
  exit 0
fi

mkdir -p dist
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

fetch() { # url sha256 file
  local got
  if ! [ -f "dist/$3" ] || [ "$(sha256 <"dist/$3")" != "$2" ]; then
    curl --proto '=https' --tlsv1.2 -fsSL --retry 3 -o "dist/$3" "$1"
  fi
  got="$(sha256 <"dist/$3")"
  if [ "$got" != "$2" ]; then
    rm -f "dist/$3"
    echo "refused $1: SHA-256 is $got, expected $2" >&2
    exit 1
  fi
}
fetch "$MC_URL" "$MC_SHA" sqlite3mc.zip
fetch "$VEC_URL" "$VEC_SHA" sqlite-vec.tar.gz
unzip -oq dist/sqlite3mc.zip -d "$tmp"
tar xzf dist/sqlite-vec.tar.gz -C "$tmp"

case "$(uname -s)" in
  Darwin) shared=(-dynamiclib -fstack-protector-strong) ;;
  Linux) shared=(-shared -fPIC -fstack-protector-strong -Wl,-z,relro,-z,now) ;;
  MINGW* | MSYS*) shared=(-shared -static-libgcc) ;;
  *) echo "unsupported platform: $(uname -s)" >&2; exit 1 ;;
esac
# No run-time extension loading and no double-quoted strings read as data; temp tables stay in memory.
"${CC:-$(command -v cc || command -v gcc || command -v clang)}" -O2 "${shared[@]}" -I"$tmp" \
  -DSQLITE_CORE -DSQLITE_VEC_STATIC -DSQLITE_ENABLE_FTS5 -DSQLITE_THREADSAFE=1 -DSQLITE_DQS=0 \
  -DSQLITE_TEMP_STORE=3 -DSQLITE_OMIT_LOAD_EXTENSION -DSQLITE_EXTRA_INIT=hn_extra_init \
  hn_sqlite.c "$tmp/sqlite-vec.c" -o "$tmp/hnsqlite.native" -lm
mv "$tmp/hnsqlite.native" dist/hnsqlite.native
echo "$stamp" >dist/stamp
echo "built dist/hnsqlite.native"
