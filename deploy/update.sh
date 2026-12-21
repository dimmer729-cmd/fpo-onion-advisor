#!/usr/bin/env bash
# Pull the latest code, rebuild the workflows from config/settings.json and
# re-import them (same ids, so they are updated in place). Run after editing
# config/settings.json or prompts/, or to get a new version.
#
#   sudo bash deploy/update.sh
#
# After the import, open n8n and check that the three workflows are still
# active (re-activate them if n8n switched them off).
set -euo pipefail
APP_DIR=${APP_DIR:-$(cd "$(dirname "$0")/.." && pwd)}
cd "$APP_DIR"
git pull --ff-only || echo "git pull skipped (local changes?)"
docker run --rm -v "$APP_DIR":/app -w /app node:22-alpine node scripts/build.js >/dev/null
docker compose pull -q && docker compose up -d
docker compose exec -T n8n n8n import:workflow --separate --input=/files/workflows
echo "Workflows updated. Check in n8n that all three are active."
