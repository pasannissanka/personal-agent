#!/usr/bin/env bash
# Fetches the pinned amalgamations into vendor/ (needs gh with a token, e.g. GH_TOKEN in CI).
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p vendor && cd vendor
gh release download v2.8.0 -R utelle/SQLite3MultipleCiphers -p "sqlite3mc-2.8.0-sqlite-3.54.1-amalgamation.zip" --clobber
gh release download v0.1.9 -R asg017/sqlite-vec -p "sqlite-vec-0.1.9-amalgamation.tar.gz" --clobber
if command -v unzip >/dev/null; then unzip -oq sqlite3mc-*.zip -d sqlite3mc; else powershell -NoProfile -Command "Expand-Archive -Force (Get-Item sqlite3mc-*.zip) sqlite3mc"; fi
tar xzf sqlite-vec-*.tar.gz
ls sqlite3mc/sqlite3mc_amalgamation.c sqlite-vec.c
