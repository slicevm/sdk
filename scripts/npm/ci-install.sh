#!/usr/bin/env bash
# `npm ci` for CI and the release workflow.
#
# The lockfile cannot list the platform packages (@slicevm/cli-<target>) of a runtime version
# before that version is published, and once it is published `npm ci` rejects the lockfile as
# out of sync. Only in that case this falls back to `npm install` (the lockfile change is not
# committed) and warns that the lockfile should be refreshed with `npm install`. Any other
# lockfile problem still fails.
set -euo pipefail

log="$(mktemp)"
if npm ci --no-audit --no-fund 2> "$log"; then
  cat "$log" >&2
  exit 0
fi
cat "$log" >&2

missing="$(grep -o 'Missing: [^ ]*' "$log" || true)"
if [ -n "$missing" ] && ! grep -v '^Missing: @slicevm/cli-' <<< "$missing" | grep -q .; then
  echo "::warning::package-lock.json lacks newly published platform packages ($(tr '\n' ' ' <<< "$missing")); refresh it with npm install"
  npm install --no-audit --no-fund
  exit 0
fi
exit 1
