#!/usr/bin/env bash
# Downloads the runtime release assets of v<version> from slicevm/slice for the targets in
# packages/platforms.json (all of them, or the ones named) and checks each before use:
#
# - its SHA-256 against the release's .sha256 file;
# - its build provenance: `gh attestation verify` must find an attestation signed by the
#   runtime's release workflow for the tag v<version>;
# - for Linux, that the binary needs no glibc newer than platforms.json's `glibc`.
#
# Each binary is extracted to <dir>/<target>/slice (slice.exe on Windows). Nothing is compiled.
# Running each binary is left to a runner of its own platform (release.yml, `check`).
# Needs GH_TOKEN for `gh`.
#
# Usage: bash scripts/npm/fetch-runtime-assets.sh <version> <dir> [target...]
set -euo pipefail

version="$1"
dir="$2"
shift 2
root="$(cd "$(dirname "$0")/../.." && pwd)"
manifest="$root/packages/platforms.json"
max_glibc="$(node -p 'require(process.argv[1]).glibc' "$manifest")"
targets="$(node -e '
  const m = require(process.argv[1]);
  const want = process.argv.slice(2);
  for (const w of want) if (!m.targets.some((t) => t.target === w)) { console.error(`unknown target ${w}`); process.exit(2); }
  for (const t of m.targets) if (!want.length || want.includes(t.target)) console.log(`${t.target} ${t.os} ${t.asset}`);
' "$manifest" "$@")"

mkdir -p "$dir/.download"
dl="$(cd "$dir/.download" && pwd)"
while read -r target os asset <&3; do
  echo "== $target: $asset (v$version)" >&2
  gh release download "v$version" -R slicevm/slice -D "$dl" -p "$asset" -p "$asset.sha256" --clobber >&2
  # The Windows assets' .sha256 files end lines with CRLF, so compare the hash itself.
  want="$(tr -d '\r' < "$dl/$asset.sha256" | awk '{print $1; exit}')"
  got="$(sha256sum "$dl/$asset" | awk '{print $1}')"
  [ -n "$want" ] && [ "$got" = "$want" ] || { echo "$asset: SHA-256 $got does not match $want" >&2; exit 1; }
  echo "$asset: SHA-256 OK" >&2
  gh attestation verify "$dl/$asset" --repo slicevm/slice \
    --signer-workflow slicevm/slice/.github/workflows/release.yml \
    --source-ref "refs/tags/v$version" --format json > /dev/null \
    || { echo "$asset: no build attestation from slicevm/slice release.yml at v$version" >&2; exit 1; }
  echo "$asset: attestation verified (release.yml at v$version)" >&2
  out="$dir/$target"
  rm -rf "$out"
  mkdir -p "$out"
  if [ "$os" = win32 ]; then
    unzip -o -j -q "$dl/$asset" slice.exe -d "$out"
    bin="$out/slice.exe"
  else
    tar -xzf "$dl/$asset" -C "$out" slice
    bin="$out/slice"
    chmod 755 "$bin"
  fi
  [ -s "$bin" ] || { echo "$asset: no slice binary inside" >&2; exit 1; }
  if [ "$os" = linux ]; then
    need="$(grep -aoE 'GLIBC_[0-9]+\.[0-9]+(\.[0-9]+)?' "$bin" | sed 's/^GLIBC_//' | sort -uV | tail -1)"
    newest="$(printf '%s\n%s\n' "$need" "$max_glibc" | sort -V | tail -1)"
    [ -n "$need" ] && [ "$newest" = "$max_glibc" ] \
      || { echo "$asset: needs glibc ${need:-unknown}, newer than $max_glibc" >&2; exit 1; }
    echo "$asset: needs glibc $need (at most $max_glibc)" >&2
  fi
done 3<<< "$targets"
rm -rf "$dl"
