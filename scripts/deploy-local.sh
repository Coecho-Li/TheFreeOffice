#!/usr/bin/env bash
# Deploy the latest successful CI-built UI artifacts to the local web root.
# SPDX-License-Identifier: LGPL-3.0-or-later
set -euo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DEST="${TFO_DEPLOY_DIR:-/home/coecho/Agent/web-for-tfo}"
BRANCH="${TFO_DEPLOY_BRANCH:-start}"
MARKER="$DEST/.tfo-deploy-run"

mkdir -p "$DEST"

run_id="$(cd "$REPO_DIR" && gh run list --branch "$BRANCH" --workflow ci.yml --status success --limit 1 --json databaseId -q '.[0].databaseId' 2>/dev/null || true)"
if [ -n "$run_id" ] && [ -f "$MARKER" ] && [ "$(cat "$MARKER" 2>/dev/null || true)" = "$run_id" ] && [ -f "$DEST/index.html" ] && [ -f "$DEST/m/index.html" ]; then
  exit 0
fi

tmp="$(mktemp -d "${TMPDIR:-/tmp}/tfo-deploy.XXXXXX")"
trap 'rm -rf "$tmp"' EXIT

if [ -n "$run_id" ]; then
  if (cd "$REPO_DIR" && gh run download "$run_id" -n tfo-ui-desktop -D "$tmp/desktop" && gh run download "$run_id" -n tfo-ui-mobile -D "$tmp/mobile"); then
    rsync -a --delete --exclude='/.tfo-deploy-run' --exclude='/m/' "$tmp/desktop/" "$DEST/"
    mkdir -p "$DEST/m"
    rsync -a --delete "$tmp/mobile/" "$DEST/m/"
    printf '%s\n' "$run_id" > "$MARKER"
    exit 0
  fi
fi

# Fallback: local dist if a CI artifact is not available yet.
if [ -f "$REPO_DIR/apps/ui-desktop/dist/index.html" ] && [ -f "$REPO_DIR/apps/ui-mobile/dist/index.html" ]; then
  rsync -a --delete --exclude='/.tfo-deploy-run' --exclude='/m/' "$REPO_DIR/apps/ui-desktop/dist/" "$DEST/"
  mkdir -p "$DEST/m"
  rsync -a --delete "$REPO_DIR/apps/ui-mobile/dist/" "$DEST/m/"
fi
