#!/usr/bin/env bash
# Installs a test build of the node bundle from this checkout, as the package will do later (WS10-P2-08):
#   sudo apps/desktop/service/linux/install.sh apps/desktop/dist/<version>
# Everything is owned by root, because the AppArmor profile trusts the path. It starts nothing and changes no setting
# of a user. `--remove` takes everything away again, but no data directory.
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
root=/usr/lib/homenode
unit=/usr/lib/systemd/user/homenode.service
profile=/etc/apparmor.d/homenode
command=/usr/local/bin/hn

[ "$(id -u)" = 0 ] || { echo "run this with sudo" >&2; exit 1; }
if [ "${1:-}" = --remove ]; then
  if [ -e "$profile" ]; then
    apparmor_parser --remove "$profile" || true # it may not be loaded
  fi
  rm -rf "$root/versions" "$root/start" "$unit" "$profile" "$command"
  exit 0
fi

# The folder itself, when a link leads to it: root must not install a link to a place that a user can write to.
bundle="$(readlink -f "${1:?the folder of a bundle, such as apps/desktop/dist/0.0.0}")"
[ -f "$bundle/manifest.json" ] || { echo "$bundle is not a complete bundle" >&2; exit 1; }
version="$(basename "$bundle")"
new="$root/versions/$version.tmp"
umask 022
mkdir -p "$root/versions"
rm -rf "$new" # of a run that was interrupted
cp -r --no-preserve=ownership "$bundle" "$new"
chmod -R u=rwX,go=rX "$new"
# A test build has the same version each time. A running hostd keeps the files that it has open.
rm -rf "${root:?}/versions/$version"
mv -T "$new" "$root/versions/$version"
install -D -m 755 "$here/start.sh" "$root/start"
install -D -m 644 "$here/homenode.service" "$unit"
mkdir -p "$(dirname "$command")"
ln -sfn "$root/start" "$command"

if [ "$(cat /sys/module/apparmor/parameters/enabled 2>/dev/null)" != Y ]; then
  echo "AppArmor is not on, so its profile is not needed."
elif [ ! -e /etc/apparmor.d/abi/4.0 ]; then
  echo "AppArmor here is older than 4.0 and cannot block user namespaces, so its profile is not needed."
else
  install -m 644 "$here/apparmor" "$profile"
  apparmor_parser --replace "$profile"
fi
echo "Installed version $version. As your own user: systemctl --user daemon-reload"
