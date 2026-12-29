#!/bin/sh
# Takes away what postinst made. The data of the users stays, also with --purge.
set -eu
@INCLUDE service/linux/place.sh@
@INCLUDE installer/linux/users.sh@

[ "$1" = remove ] || exit 0
drop_profile
rm -rf "$root/versions"
rmdir "$root" 2>/dev/null || true
[ "$(readlink /usr/bin/hn)" != "$root/start" ] || rm /usr/bin/hn
reload_all
echo "Home Node is removed. Its data stays, for each user in ~/.homenode or where HN_DATA_DIR says."
