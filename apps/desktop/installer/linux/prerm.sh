#!/bin/sh
# Stops hostd before its programs go. An update leaves it alone.
set -eu
@INCLUDE installer/linux/users.sh@

[ "$1" = remove ] || exit 0
for each in $(sessions); do
  # A user who never had it has no such unit.
  systemctl_of "$each" disable --now homenode 2>/dev/null || true
done
