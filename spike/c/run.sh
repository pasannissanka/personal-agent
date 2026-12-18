#!/usr/bin/env bash
# P0-SPK-c harness. CI only: it writes a canary into ~/.ssh. Results go to $OUT/*.json.
# Usage: bash run.sh <label>   (label names this pass, e.g. "default" or "apparmor-profile")
set -uo pipefail
[ "${CI:-}" = "true" ] || { echo "run.sh writes to ~/.ssh; CI only" >&2; exit 2; }
cd "$(dirname "$0")"
label="${1:-default}"
OUT="${OUT:?}"; mkdir -p "$OUT"
BIN="$PWD/target/release/hnjail-spike"
W="$(mktemp -d)"; mkdir -p "$W/proxy" "$W/decoy"
PROXY="$W/proxy/proxy.sock"; DECOY="$W/decoy/decoy.sock"; PORT=18080

mkdir -p ~/.ssh && echo "hn-spike-canary-not-a-key" > ~/.ssh/hn_spike_canary && chmod 600 ~/.ssh/hn_spike_canary
"$BIN" serve "$PROXY" 2>/dev/null & P1=$!
"$BIN" serve "$DECOY" 2>/dev/null & P2=$!
python3 -m http.server "$PORT" --bind 127.0.0.1 >/dev/null 2>&1 & P3=$!
trap 'kill $P1 $P2 $P3 2>/dev/null; rm -f ~/.ssh/hn_spike_canary ~/hn_spike_written' EXIT
for i in $(seq 1 20); do [ -S "$PROXY" ] && [ -S "$DECOY" ] && break; sleep 0.2; done
sleep 1

export HN_SPIKE_PARENT_SECRET="parent-only-test-value"
probe=("$BIN" probe "$PROXY" "$DECOY" "$PORT")

# 1. Baseline, unjailed: the checks must be able to see access, or a jailed "deny" proves nothing.
HN_SPIKE_REAL_HOME="$HOME" "${probe[@]}" > "$OUT/$label-baseline.json"; echo "baseline exit=$?"
rm -f ~/hn_spike_written

# 2. Jailed.
"$BIN" launch "$PROXY" "${probe[@]}" > "$OUT/$label-jailed.json"; echo "jailed exit=$?"
if [ "$(uname -s)" = Darwin ]; then
  log show --last 2m --style compact --predicate 'sender == "Sandbox" OR eventMessage CONTAINS "Sandbox"' 2>/dev/null \
    | grep -i "hnjail\|deny" | tail -60 > "$OUT/$label-sandbox-denials.txt" || true
fi
[ -f ~/hn_spike_written ] && echo '{"leak": "child wrote to home"}' >> "$OUT/$label-jailed.json"

# 3. Fail closed. macOS: a malformed profile. Linux: a kernel without Landlock, simulated by a seccomp filter
#    that makes landlock_create_ruleset return ENOSYS (what an old or Landlock-less kernel returns).
if [ "$(uname -s)" = Darwin ]; then
  HN_SPIKE_BREAK_PROFILE=1 "$BIN" launch "$PROXY" "${probe[@]}" > "$OUT/$label-failclosed.json"
else
  sudo systemd-run --quiet --wait --pipe --collect -p User="$(id -un)" \
    -p SystemCallFilter='~landlock_create_ruleset' -p SystemCallErrorNumber=ENOSYS \
    -E HOME="$HOME" -E HN_SPIKE_PARENT_SECRET="$HN_SPIKE_PARENT_SECRET" \
    "$BIN" launch "$PROXY" "${probe[@]}" > "$OUT/$label-failclosed.json"
fi
echo "failclosed exit=$?" | tee "$OUT/$label-failclosed.exit"

for f in baseline jailed failclosed; do echo "== $label-$f"; cat "$OUT/$label-$f.json"; done
