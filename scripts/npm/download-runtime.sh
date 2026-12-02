#!/usr/bin/env bash
# Downloads the linux x64 runtime release v<version> from slicevm/slice, checks its SHA-256 and
# version, and prints the path of the `slice` binary. Needs GH_TOKEN for `gh`.
#
# Usage: bash scripts/npm/download-runtime.sh <version> <dir>
set -euo pipefail

version="$1"
dir="$2"
mkdir -p "$dir"
cd "$dir"
gh release download "v$version" -R slicevm/slice -p 'slice-linux-x86_64.tar.gz*' --clobber >&2
sha256sum -c slice-linux-x86_64.tar.gz.sha256 >&2
tar -xzf slice-linux-x86_64.tar.gz
bin="$(find "$PWD" -type f -name slice | head -1)"
chmod +x "$bin"
"$bin" --version | grep -q "v$version" || { echo "binary is not v$version" >&2; exit 1; }
echo "$bin"
