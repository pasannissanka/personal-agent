#!/bin/sh
# Adds the version of this package beside the ones that are there (ADR-0054). It switches nothing: a hostd that runs
# goes on, and the starter takes the new version at the next start.
set -eu
version='@VERSION@'
@INCLUDE service/linux/place.sh@
@INCLUDE installer/linux/users.sh@

[ "$1" = configure ] || exit 0

is_first=yes
[ -d "$root/versions" ] && is_first=no

# dpkg owns the files of `package` and takes them away with the next version. These are the same files under a second
# name, which it does not know. Only a renamed folder is complete.
new="$root/versions/$version.tmp"
rm -rf "$new" # of a run that was interrupted
mkdir -p "$root/versions"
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
