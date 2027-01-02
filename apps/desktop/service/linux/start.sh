#!/bin/sh
# The starter (ADR-0054): becomes hostd of the newest version beside it, or of the one before when the newest does not
# start. Installed as /usr/lib/homenode/start, and `hn` is a link to it. The marks of the versions are described in
# apps/host/src/update/marks.ts. The starter on Windows follows the same rules (service/windows/src/versions.rs).
set -eu
export LC_ALL=C
# Bun reads its own variables before any code of hostd runs, and with some of them it runs other code (C-07).
names="$(env)" && names="$(printf '%s\n' "$names" | sed -n 's/^\(BUN_[A-Za-z0-9_]*\)=.*/\1/p')" || exit 78
for name in $names; do unset "$name"; done
root="$(dirname "$(readlink -f "$0")")"
data="${HN_DATA_DIR:-${HOME:-}/.homenode}"
marks="$data/version-marks"
most_starts=3

# Newest first. Only a folder with its final name is complete. `~` sorts 1.0.0-rc.1 before 1.0.0.
versions="$(
  for folder in "$root"/versions/*/; do basename "$folder"; done |
    grep -Ex '[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?' | grep -v '\.tmp$' |
    sed 's/-/~/' | sort -Vr | sed 's/~/-/'
)" || true
if [ -z "$versions" ]; then
  echo "no complete version in $root/versions" >&2
  # Starting again does not help: systemd does not, after this code.
  exit 78
fi

# The words behind this version: `good`, `starts <count> [code]`, `failed [code]`, or nothing.
mark_of() {
  [ -f "$marks" ] && [ -r "$marks" ] || return 0
  found=
  while read -r of words || [ -n "$of" ]; do
    [ "$of" != "$1" ] || found="$words"
  done < "$marks"
  echo "$found"
}

# Replaces the line of this version. A power cut leaves the old file or the new one.
set_mark() {
  (
    # Never write over marks that cannot be read.
    [ ! -e "$marks" ] || { [ -f "$marks" ] && [ -r "$marks" ]; } || exit 1
    umask 077
    {
      if [ -f "$marks" ]; then
        while read -r of words || [ -n "$of" ]; do
          [ "$of" = "$1" ] || echo "$of $words"
        done < "$marks"
      fi
      echo "$1 $2"
    } > "$marks.tmp" && sync "$marks.tmp" && mv -f "$marks.tmp" "$marks"
  ) 2>/dev/null
}

fails() {
  echo "Home Node $1 does not start ($2), so the version before it runs" >&2
  set_mark "$1" "failed $2" || true
}

newest="$(echo "$versions" | head -n 1)"
# The one to go back to: the newest that has served before, else the newest that has not failed.
before=
for version in $(echo "$versions" | tail -n +2); do
  case "$(mark_of "$version")" in
    good | "good "*) before="$version" && break ;;
    failed*) ;;
    *) before="${before:-$version}" ;;
  esac
done

version="$newest"
# With nothing to go back to, there is nothing to decide. systemd ends a loop (homenode.service).
if [ -n "$before" ]; then
  mark="$(mark_of "$newest")"
  case "$mark" in
    good | "good "*) ;;
    failed*) version="$before" ;;
    *)
      # Only a start of hostd counts, and not a command such as `hn status`.
      if [ $# = 0 ]; then
        starts=0
        code=
        case "$mark" in
          "starts "[1-9]*)
            starts="${mark#starts }"
            case "$starts" in *" "*) code="${starts#* }" ;; esac
            starts="${starts%% *}"
            code="${code%% *}"
            ;;
        esac
        # What is not a number of a sane size counts as no mark, and what is not a code is not shown (C-26).
        case "$starts" in *[!0-9]* | ?????*) starts=0 ;; esac
        case "$code" in
          *[!a-z._]* | .* | *. | *.*.*) code= ;;
          *.*) ;;
          *) code= ;;
        esac
        if [ "$starts" -ge "$most_starts" ]; then
          fails "$newest" "${code:-starter.no_answer}"
          version="$before"
        elif [ "$starts" = 0 ] && ! timeout -k 5 120 "$root/versions/$newest/hostd" self-test >&2; then
          # It opens nothing of the user, so a version that cannot run on this machine has touched no data.
          fails "$newest" starter.check_failed
          version="$before"
        else
          # Where this cannot be stored, hostd cannot store anything either.
          set_mark "$newest" "starts $((starts + 1))" || true
        fi
      fi
      ;;
  esac
fi
exec "$root/versions/$version/hostd" "$@"
