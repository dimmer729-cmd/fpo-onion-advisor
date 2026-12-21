#!/usr/bin/env bash
# Store the API keys in n8n's encrypted credential store, on the server.
# Keys are typed at hidden prompts, passed to a throw-away container by
# environment variable, imported into n8n (which encrypts them) and the
# temporary file is deleted. Nothing is written to shell history or the repo.
#
#   sudo bash deploy/add-keys.sh
#
# Leave a prompt empty to skip that key (for example to keep an existing one).
set -euo pipefail
APP_DIR=${APP_DIR:-$(cd "$(dirname "$0")/.." && pwd)}
cd "$APP_DIR"

ask() { local v; read -r -s -p "$1: " v </dev/tty; echo >&2; printf '%s' "$v"; }

echo "Paste each key and press Enter (input is hidden). Empty = skip."
GEMINI_API_KEY=$(ask "Gemini API key (aistudio.google.com -> Get API key)")
DATAGOV_API_KEY=$(ask "data.gov.in API key (data.gov.in -> My Account)")
WA_TOKEN=$(ask "WhatsApp permanent access token (System User token)")
ANTHROPIC_API_KEY=$(ask "Anthropic API key (only if AI_PROVIDER=claude)")
OPENWEATHER_API_KEY=$(ask "OpenWeather API key (only if WEATHER_PROVIDER=openweather)")
export GEMINI_API_KEY DATAGOV_API_KEY WA_TOKEN ANTHROPIC_API_KEY OPENWEATHER_API_KEY

tmp=n8n/credentials/credentials.local.json
trap 'rm -f "$APP_DIR/$tmp"' EXIT
# make-credentials.js requires WA + data.gov.in; fill skipped ones so the rest can still be imported
docker run --rm -u "$(id -u):$(id -g)" -v "$APP_DIR":/app -w /app \
  -e GEMINI_API_KEY -e ANTHROPIC_API_KEY -e OPENWEATHER_API_KEY \
  -e WA_TOKEN="${WA_TOKEN:-skip}" -e DATAGOV_API_KEY="${DATAGOV_API_KEY:-skip}" \
  node:22-alpine node scripts/make-credentials.js "$tmp" >/dev/null
# drop the placeholders for skipped keys
docker run --rm -u "$(id -u):$(id -g)" -v "$APP_DIR":/app -w /app node:22-alpine node -e '
  const fs = require("fs"); const f = process.argv[1];
  const c = JSON.parse(fs.readFileSync(f, "utf8")).filter((x) => !/^(Bearer )?skip$/.test(x.data.value));
  fs.writeFileSync(f, JSON.stringify(c)); console.log("importing: " + c.map((x) => x.name).join(", "));
' "$tmp"
chmod 644 "$tmp" # readable by the n8n container user for the import only; deleted on exit
docker compose exec -T n8n n8n import:credentials --input=/files/credentials/credentials.local.json
echo "Done. The keys are stored encrypted in n8n; the temporary file has been deleted."
