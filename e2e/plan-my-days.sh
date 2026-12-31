#!/usr/bin/env bash
# Runs apps/desktop/src-tauri/tests/path.rs. Needs the page, the installed service (service/linux/install.sh) and a
# systemd user session, and says what hostd said when the test fails.
set -euo pipefail
cd "$(dirname "$0")/.."

XDG_RUNTIME_DIR="/run/user/$(id -u)"
export XDG_RUNTIME_DIR
# The test clears up itself, but not when it is stopped with Ctrl+C.
clear_up() {
  local left="$XDG_RUNTIME_DIR/systemd/user/homenode.service.d/tray-test.conf"
  if [ -e "$left" ]; then
    systemctl --user stop homenode || true
    rm "$left"
    systemctl --user daemon-reload
  fi
}
trap clear_up EXIT
systemctl --user daemon-reload
path=(cargo test -p hn-desktop --features app --locked --test path)
"${path[@]}" --no-run
# The plan is for today, so the day must not end meanwhile.
case "$(date +%H:%M)" in 23:5[5-9]) sleep 300 ;; esac
said="$(mktemp)"
dbus-run-session -- xvfb-run -a "${path[@]}" -- --ignored --nocapture |
  tee "$said" || {
  journalctl --user -u homenode --no-pager -n 100
  exit 1
}
# A name that matches no test would pass too.
grep -q ' 1 passed' "$said"
