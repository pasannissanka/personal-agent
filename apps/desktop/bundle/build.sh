#!/usr/bin/env bash
# Builds the node bundle for this machine: dist/<version>/ with hostd, hn, agentd, hn-jail and engined, the licence
# texts and a manifest of hashes (ADR-0054). An unsigned test build. Needs what `pnpm verify` needs, and on Linux
# OR-Tools from crates/engined/install-ortools.sh.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../../.."

version="$(bun -p 'require("./apps/host/package.json").version')"
out="$PWD/apps/desktop/dist"
folder="$out/$version"
new="$folder.tmp" # only a renamed folder is complete
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
rm -rf "$new"
mkdir -p "$new"

exe=""
ortools=""
features=()
case "$(uname -s)" in
  Linux)
    ortools=/usr/lib/homenode/ortools-9.15.6755
    features=(--features engined/cpsat)
    ;;
  MINGW* | MSYS*) exe=.exe ;;
esac

pnpm --filter @hn/host --filter @hn/agentd build
# Without this the programs hold the paths of this machine, with the name of its user (C-21).
native() { if command -v cygpath >/dev/null; then cygpath -w "$1"; else echo "$1"; fi; }
sep=$'\x1f'
CARGO_ENCODED_RUSTFLAGS="--remap-path-prefix=$(native "${CARGO_HOME:-$HOME/.cargo}")=/cargo${sep}--remap-path-prefix=$(native "$PWD")=/src"
export CARGO_ENCODED_RUSTFLAGS
cargo build --release --locked -p hn-jail
if [ -n "$ortools" ]; then
  # Before the folder that build.rs names, so that engined takes the libraries of its own bundle.
  # shellcheck disable=SC2016 # the loader reads $ORIGIN, not this shell
  cargo rustc --release --locked -p engined --features cpsat -- -C 'link-arg=-Wl,-rpath,$ORIGIN/lib/ortools/.libs'
  mkdir -p "$new/lib/ortools"
  cp -r "$ortools/ortools/.libs" "$new/lib/ortools/.libs"
  cp -r "$ortools/ortools.libs" "$new/lib/ortools.libs"
  rm "$new/lib/ortools/.libs/libortools.so" # only a linker needs this name
else
  cargo build --release --locked -p engined
fi
cp "apps/host/dist/hostd$exe" "apps/agentd/dist/agentd$exe" "$new"
cp "target/release/hn-jail$exe" "target/release/engined$exe" "$new"
if [ -n "$exe" ]; then
  # A link would need an administrator.
  printf '@"%%~dp0hostd.exe" %%*\r\n' > "$new/hn.cmd"
else
  ln -s hostd "$new/hn"
fi

cargo metadata --format-version 1 --locked > "$work/cargo.json"
cargo tree --locked -p hn-jail -p engined ${features[@]+"${features[@]}"} -e normal,no-proc-macro \
  --prefix none -f '{p}' > "$work/tree.txt"
bun apps/desktop/bundle/finish.ts "$new" "$version" "$work"

chmod -R u=rwX,go=rX "$new"
rm -rf "$folder"
mv "$new" "$folder"
echo "$folder"
