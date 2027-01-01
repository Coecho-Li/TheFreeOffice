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
if [ -n "$run_id" ] && [ -f "$MARKER" ] && [ "$(cat "$MARKER" 2>/dev/null || true)" = "$run_id" ] && [ -f "$DEST/index.html" ]; then
  exit 0
fi

tmp="$(mktemp -d "${TMPDIR:-/tmp}/tfo-deploy.XXXXXX")"
trap 'rm -rf "$tmp"' EXIT

if [ -n "$run_id" ]; then
  if (cd "$REPO_DIR" && gh run download "$run_id" -n tfo-ui -D "$tmp/ui"); then
    rsync -a --delete --exclude='/.tfo-deploy-run' "$tmp/ui/" "$DEST/"
    printf '%s\n' "$run_id" > "$MARKER"
    exit 0
  fi
fi

# Fallback: local dist if a CI artifact is not available yet.
if [ -f "$REPO_DIR/apps/ui-desktop/dist/index.html" ]; then
  rsync -a --delete --exclude='/.tfo-deploy-run' "$REPO_DIR/apps/ui-desktop/dist/" "$DEST/"
fi
