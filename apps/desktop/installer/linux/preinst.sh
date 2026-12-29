#!/bin/sh
# Refuses to put an older version over a newer one: the older one could not open the database (ADR-0054).
set -eu
export LC_ALL=C
version='@VERSION@'
root=/usr/lib/homenode

# `~` sorts 1.0.0-rc.1 before 1.0.0, as in the starter.
newest="$(
  {
    echo "$version"
    for folder in "$root"/versions/*/; do basename "$folder"; done |
      grep -Ex '[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?' | grep -v '\.tmp$'
  } | sed 's/-/~/' | sort -V | tail -n 1 | sed 's/~/-/'
)"
if [ "$newest" != "$version" ]; then
  echo "Home Node $newest is installed, which is newer than $version. Remove it first to go back; your data stays." >&2
  exit 1
fi
