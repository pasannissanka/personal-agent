#!/usr/bin/env bash
# Packs the app and a node bundle into an installer for this machine, a .deb or a setup.exe (ADR-0054):
#   apps/desktop/installer/build.sh [bundle folder]      # default: dist/<version>, from bundle/build.sh
# An unsigned test build, as its name says. It prints the path of the installer. HN_APP_BUILT=1 packs the app that
# target/release has already.
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
bundle="${1:-$here/dist/$(bun -p 'require(process.argv[1]).version' "$here/../host/package.json")}"
bundle="$(cd "$bundle" && pwd)"
version="$(bun -p 'require(process.argv[1]).version' "$bundle/manifest.json")"
work="$here/dist/installer-work"
out="$here/dist/installers"
native() { if command -v cygpath >/dev/null; then cygpath -w "$1"; else echo "$1"; fi; }

cd "$here/../.."
if [ "${HN_APP_BUILT:-}" != 1 ]; then
  # Without this the programs hold the paths of this machine, with the name of its user (C-21).
  sep=$'\x1f'
  CARGO_ENCODED_RUSTFLAGS="--remap-path-prefix=$(native "${CARGO_HOME:-$HOME/.cargo}")=/cargo${sep}--remap-path-prefix=$(native "$PWD")=/src"
  export CARGO_ENCODED_RUSTFLAGS
  # Tauri would merge it over the settings of the app that the tests have checked (C-22).
  unset TAURI_CONFIG
  # The page is a part of the program.
  pnpm --filter @hn/client build >&2
  cargo build --release --locked -p hn-desktop --features app >&2
  cargo build --release --locked -p hn-starter >&2
fi
programs=(target/release/hn-desktop)
case "$(uname -s)" in
  Linux) kind=deb ;;
  *)
    kind=nsis
    programs=(target/release/{hn-desktop,hn-starter,hn}.exe)
    ;;
esac
cargo_home="${CARGO_HOME:-$HOME/.cargo}"
if grep -aqF -e "$cargo_home" -e "$(native "$cargo_home")" -e "$PWD/" -e "$(native "$PWD/")" "${programs[@]}"; then
  echo "a program holds a path of this machine: build it without HN_APP_BUILT=1 (C-21)" >&2
  exit 1
fi
built="$(mktemp -d)"
trap 'rm -rf "$built"' EXIT
cargo metadata --format-version 1 --locked > "$built/cargo.json"
cargo tree --locked -p hn-desktop -p hn-starter --features hn-desktop/app -e normal,no-proc-macro \
  --prefix none -f '{p}' > "$built/tree.txt"
cp apps/client/dist/web.js.map "$built"
bun "$here/installer/stage.ts" "$(native "$bundle")" "$(native "$built")" "$(native "$work")" "$(native "$PWD/target/release")"

packed="$PWD/target/release/bundle/$kind"
rm -rf "$packed"
cd "$here/src-tauri"
# Not told of the feature `app`: Tauri would then ask for libappindicator, which our tray does not use.
pnpm exec tauri bundle --ci --no-sign --bundles "$kind" --config "$(native "$work/tauri.json")" >&2
mkdir -p "$out"
if [ "$kind" = deb ]; then
  name="home-node_${version}_$(dpkg --print-architecture)_unsigned-test-build.deb"
  # Tauri adds a library for GStreamer to every package. Our app never loads it, and it would be the only file here
  # without a licence text or a pinned version (C-25).
  dpkg-deb -R "$packed"/*.deb "$built/deb"
  rm -r "$built/deb/usr/lib/Home Node"
  sed -i '\|usr/lib/Home Node/|d' "$built/deb/DEBIAN/md5sums"
  dpkg-deb --root-owner-group -Zzstd -b "$built/deb" "$out/$name" >&2
else
  name="home-node_${version}_x64_unsigned-test-build_setup.exe"
  mv "$packed"/*.exe "$out/$name"
fi
rm -rf "$work"
echo "$out/$name"
