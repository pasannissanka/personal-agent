#!/bin/sh
# Adds the version of this package beside the ones that are there (ADR-0054). It switches nothing: a hostd that runs
# goes on, and the starter takes the new version at the next start.
set -eu
version='@VERSION@'
@INCLUDE service/linux/place.sh@
@INCLUDE installer/linux/users.sh@

# Whether each user with the data directory of a node has this version marked good, and there is one at least. Their
# marks (apps/host/src/update/marks.ts) are read as that user, and root takes no output from it: any program of theirs could hold that open.
is_good_for_all() {
  getent passwd | awk -F: '$3 >= 1000 && $3 < 65534 { print $1 ":" $6 }' | {
    seen=no
    while IFS=: read -r name home; do
      code=0
      # shellcheck disable=SC2016 # for the shell of that user
      setsid --wait timeout -k 5 10 runuser -u "$name" -- sh -c '
        [ -d "$1/.homenode" ] || exit 3
        head -c 65536 "$1/.homenode/version-marks" | grep -Fxq "$2 good"
      ' sh "$home" "$1" </dev/null >/dev/null 2>&1 || code=$?
      case "$code" in
        0) seen=yes ;;
        3) ;; # no node
        *) exit 1 ;; # who gives no answer may need the old versions
      esac
    done
    [ "$seen" = yes ]
  }
}

# The version before this one stays. Those before that one go, once nobody can need to go back to them (ADR-0054).
remove_old_versions() {
  # As in start.sh. `~` sorts 1.0.0-rc.1 before 1.0.0.
  older="$(
    for folder in "$root"/versions/*/; do basename "$folder"; done |
      grep -Ex '[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?' | grep -v '\.tmp$' |
      sed 's/-/~/' | LC_ALL=C sort -Vr | sed 's/~/-/' |
      awk -v this="$version" 'found; $0 == this { found = 1 }'
  )"
  before="$(echo "$older" | head -n 1)"
  [ -n "$before" ] && is_good_for_all "$before" || return 0
  for each in $(echo "$older" | tail -n +2); do
    # First the name, so that no half of it counts as complete.
    mv -T "$root/versions/$each" "$root/versions/$each.tmp"
    rm -rf "$root/versions/$each.tmp"
  done
}

[ "$1" = configure ] || exit 0

is_first=yes
[ -d "$root/versions" ] && is_first=no

# dpkg owns the files of `package` and takes them away with the next version. These are the same files under a second
# name, which it does not know. Only a renamed folder is complete.
new="$root/versions/$version.tmp"
mkdir -p "$root/versions"
rm -rf "$root"/versions/*.tmp # of a run that was interrupted
cp -a --link "$root/package/$version" "$new"
(cd "$new" && sha256sum --check --quiet --strict "$root/package/$version.sha256") || {
  echo "the package is damaged: a file of Home Node $version is not the one that was built" >&2
  rm -rf "$new"
  exit 1
}
ln -s hostd "$new/hn"
rm -rf "${root:?}/versions/$version" # the same version again; a running hostd keeps the files that it has open
mv -T "$new" "$root/versions/$version"

if [ ! -e /usr/bin/hn ] || [ "$(readlink /usr/bin/hn)" = "$root/start" ]; then
  ln -sfn "$root/start" /usr/bin/hn
else
  echo "/usr/bin/hn belongs to another program. Home Node's is $root/start."
fi
remove_old_versions || true # they are only in the way
load_profile "$root/package/apparmor"
reload_all

if [ "$is_first" = no ]; then
  echo "Home Node $version is installed. The version before it stays, and a hostd that runs goes on until its next start."
  exit 0
fi
# Only for the one who installs it: every account of this machine shares the programs, and not everyone wants a node.
user="${SUDO_UID:-${PKEXEC_UID:-0}}"
if [ "$user" != 0 ] && [ -S "/run/user/$user/bus" ] && systemctl_of "$user" enable --now homenode; then
  echo "hostd runs now, and at each login of $(id -nu "$user"). Choose the models with: hn setup"
else
  echo "Start hostd as your own user, from the tray of Home Node or with: systemctl --user enable --now homenode"
fi
