#!/usr/bin/env bash
# Puts the pinned OR-Tools under /usr/lib, where the build with the feature `cpsat` links it and the jail lets engined
# read it (ADR-0053). Needs root, curl and unzip. Linux only.
#
# The libraries come from Google's Python wheel: it is built for glibc 2.28 and later, on x64 and arm64.
# A new version: change it here with both hashes from https://pypi.org/project/ortools/#files, and in build.rs.
set -euo pipefail

version=9.15.6755
target="/usr/lib/homenode/ortools-$version"
files=https://files.pythonhosted.org/packages
case "$(uname -s)-$(uname -m)" in
  Linux-x86_64)
    url="$files/49/0f/6d6d722102a0ceccf4a5038e2bc91d023da84a6dba98482a4634df3d27ab/ortools-9.15.6755-cp312-cp312-manylinux_2_27_x86_64.manylinux_2_28_x86_64.whl"
    sha256=033836c0eb33bc72697a299e0caedbb25fc9d1cee0b13832d69cb30405f57b3e
    ;;
  Linux-aarch64)
    url="$files/86/a9/37cb31fc5ffbec2650ebb0d2538a83842b5693a788a0ec6057559dab1169/ortools-9.15.6755-cp312-cp312-manylinux_2_26_aarch64.manylinux_2_28_aarch64.whl"
    sha256=3cd6bec0a2e00e3891a53e3b436f45a1000269f302085572f49e9856b7f8eaf0
    ;;
  *)
    echo "no pinned OR-Tools for this system" >&2
    exit 1
    ;;
esac

[ -e "$target" ] && { echo "$target is there already"; exit 0; }
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
curl --proto '=https' --fail --silent --show-error --location --retry 3 --output "$work/wheel" "$url"
echo "$sha256  $work/wheel" | sha256sum --check --quiet
unzip -q "$work/wheel" 'ortools/.libs/*' 'ortools.libs/*' '*.dist-info/licenses/LICENSE' -d "$work/files"
# The name that a linker looks for.
ln -s libortools.so.9 "$work/files/ortools/.libs/libortools.so"
chmod -R u=rwX,go=rX "$work/files"
mkdir -p "$(dirname "$target")"
rm -rf "$target.new" # of a run that was interrupted
cp -r --no-preserve=ownership "$work/files" "$target.new"
mv -T "$target.new" "$target"
echo "$target"
