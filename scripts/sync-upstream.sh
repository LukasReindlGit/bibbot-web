#!/usr/bin/env bash
# Re-vendor the BibBot data/logic files from upstream (https://github.com/stefanw/bibbot).
# Usage: scripts/sync-upstream.sh [git-ref]   (default: main)
set -euo pipefail
cd "$(dirname "$0")/.."
REF="${1:-main}"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
git clone -q https://github.com/stefanw/bibbot.git "$TMP/bibbot"
git -C "$TMP/bibbot" checkout -q "$REF"
for f in sources providers sites extractor converters utils types test_utils sourcebot tabrunner const sitebot ui services; do
  { echo "// @ts-nocheck"; cat "$TMP/bibbot/src/$f.ts"; } > "vendor/bibbot/$f.ts"
done
cp "$TMP/bibbot/LICENSE" LICENSE
{
  echo "repo: https://github.com/stefanw/bibbot"
  echo "commit: $(git -C "$TMP/bibbot" rev-parse HEAD)"
  echo "version: $(sed -n 's/.*"version": "\(.*\)".*/\1/p' "$TMP/bibbot/package.json" | head -1)"
} > vendor/bibbot/UPSTREAM
echo "Synced to $(cat vendor/bibbot/UPSTREAM | tr '\n' ' ')"
