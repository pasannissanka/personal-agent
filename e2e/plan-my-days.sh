#!/usr/bin/env bash
# Runs apps/desktop/src-tauri/tests/path.rs. Needs the page, the installed service (service/linux/install.sh) and a
# systemd user session, and says what hostd said when the test fails.
set -euo pipefail
cd "$(dirname "$0")/.."

XDG_RUNTIME_DIR="/run/user/$(id -u)"
export XDG_RUNTIME_DIR
systemctl --user daemon-reload
said="$(mktemp)"
dbus-run-session -- xvfb-run -a cargo test -p hn-desktop --features app --locked --test path -- --ignored --nocapture |
  tee "$said" || {
  journalctl --user -u homenode --no-pager -n 100
  exit 1
}
# A name that matches no test would pass too.
grep -q ' 1 passed' "$said"
