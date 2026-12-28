#!/bin/sh
# Stops hostd before its programs go. An update leaves it alone.
set -eu
@INCLUDE installer/linux/users.sh@

[ "$1" = remove ] || exit 0
for each in $(sessions); do
  systemctl_of "$each" disable --now homenode ||
    echo "hostd of $(id -nu "$each") could not be stopped. It ends when they log out."
done
