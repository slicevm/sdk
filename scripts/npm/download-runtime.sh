#!/usr/bin/env bash
# Downloads the linux x64 runtime release v<version> from slicevm/slice with the checks of
# fetch-runtime-assets.sh (SHA-256, build attestation, glibc), checks its version, and prints
# the path of the `slice` binary. Needs GH_TOKEN for `gh`.
#
# Usage: bash scripts/npm/download-runtime.sh <version> <dir>
set -euo pipefail

version="$1"
dir="$2"
bash "$(dirname "$0")/fetch-runtime-assets.sh" "$version" "$dir" linux-x64-gnu
bin="$(cd "$dir/linux-x64-gnu" && pwd)/slice"
"$bin" --version | grep -q "v$version" || { echo "binary is not v$version" >&2; exit 1; }
echo "$bin"
