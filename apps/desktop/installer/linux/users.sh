# Taken into the scripts of the package (installer/stage.ts). For sh.

# The users with a session of their own, by number.
sessions() {
  for bus in /run/user/*/bus; do
    [ -S "$bus" ] || continue
    uid="${bus#/run/user/}"
    echo "${uid%/bus}"
  done
}

# Runs systemctl --user as this user, and never as root: away from root's terminal, and not for longer than a stop of
# hostd takes, because the answer comes from a program of that user.
systemctl_of() {
  of="$1"
  shift
  setsid --wait timeout 60 runuser -u "$(id -nu "$of")" -- env "XDG_RUNTIME_DIR=/run/user/$of" \
    "DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/$of/bus" systemctl --user "$@" </dev/null
}

reload_all() {
  for each in $(sessions); do systemctl_of "$each" daemon-reload || true; done
}
