#!/bin/sh
# The starter (ADR-0054): becomes hostd of the newest version beside it. Installed as /usr/lib/homenode/start, and `hn`
# is a link to it. Going back from a version that fails comes with WS10-P2-10.
set -eu
export LC_ALL=C
root="$(dirname "$(readlink -f "$0")")"
# Only a folder with its final name is complete. `~` sorts 1.0.0-rc.1 before 1.0.0.
version="$(
  for folder in "$root"/versions/*/; do basename "$folder"; done |
    grep -Ex '[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?' | grep -v '\.tmp$' |
    sed 's/-/~/' | sort -V | tail -n 1 | sed 's/~/-/'
)" || true
if [ -z "$version" ]; then
  echo "no complete version in $root/versions" >&2
  # Starting again does not help: systemd does not, after this code.
  exit 78
fi
exec "$root/versions/$version/hostd" "$@"
