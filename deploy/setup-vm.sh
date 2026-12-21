#!/usr/bin/env bash
# One-command setup of FPO Onion Advisor on a fresh Linux VM.
#
# Tested target: Ubuntu 22.04 / 24.04 (also Debian 12), x86-64 or ARM64, 1 GB RAM or more.
# Works on free VMs such as Oracle Cloud "Always Free" or Google Cloud e2-micro,
# and on any small VPS. Run it on the VM:
#
#   curl -fsSL https://raw.githubusercontent.com/dimmer729-cmd/fpo-onion-advisor/main/deploy/setup-vm.sh | sudo bash
#
# Optional environment variables:
#   DOMAIN=n8n.myfpo.in   your own domain (A record -> this VM). Default: <public-ip>.sslip.io
#   APP_DIR=/opt/fpo-onion-advisor
#   REPO_URL=https://github.com/dimmer729-cmd/fpo-onion-advisor.git
#
# What it does: adds swap on small machines, installs Docker, opens ports 80/443
# in the VM's own firewall, clones the repo, writes .env (domain + a fresh
# encryption key), builds the workflows from config/settings.json, starts
# n8n + Caddy (automatic HTTPS) and imports the three workflows.
# It never asks for or stores API keys: run deploy/add-keys.sh for that.
# Safe to run again.
set -euo pipefail

# Everything runs inside main(), so a piped `curl | bash` is read in full before
# any command (some read stdin) runs.
main() {

REPO_URL=${REPO_URL:-https://github.com/dimmer729-cmd/fpo-onion-advisor.git}
APP_DIR=${APP_DIR:-/opt/fpo-onion-advisor}

say() { printf '\n\033[1;32m==> %s\033[0m\n' "$*"; }
warn() { printf '\033[1;33m!! %s\033[0m\n' "$*"; }

if [ "$(id -u)" -ne 0 ]; then echo "Run as root: sudo bash $0"; exit 1; fi

say "Base packages"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq ca-certificates curl git openssl >/dev/null

say "Swap (n8n needs ~1 GB; small VMs get a 2 GB swap file)"
mem_mb=$(awk '/MemTotal/ {print int($2/1024)}' /proc/meminfo)
if [ "$mem_mb" -lt 3000 ] && ! swapon --show | grep -q .; then
  fallocate -l 2G /swapfile || dd if=/dev/zero of=/swapfile bs=1M count=2048
  chmod 600 /swapfile && mkswap /swapfile >/dev/null && swapon /swapfile
  grep -q '^/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
  echo "added 2 GB swap (RAM ${mem_mb} MB)"
else
  echo "RAM ${mem_mb} MB, swap: $(swapon --show --noheadings | wc -l) device(s); nothing to do"
fi

say "Docker"
if ! command -v docker >/dev/null 2>&1; then
  curl -fsSL https://get.docker.com | sh
fi
systemctl enable --now docker >/dev/null 2>&1 || true
docker compose version >/dev/null

say "Firewall on the VM (ports 80 and 443)"
if command -v ufw >/dev/null 2>&1 && ufw status | grep -q 'Status: active'; then
  ufw allow 80/tcp >/dev/null && ufw allow 443/tcp >/dev/null && echo "ufw: opened 80, 443"
fi
# Oracle Cloud's Ubuntu images ship iptables rules that reject everything but SSH.
if command -v iptables >/dev/null 2>&1 && iptables -S INPUT 2>/dev/null | grep -q -- '-j REJECT'; then
  for p in 80 443; do
    iptables -C INPUT -p tcp --dport "$p" -j ACCEPT 2>/dev/null || iptables -I INPUT 5 -p tcp --dport "$p" -j ACCEPT
  done
  if command -v netfilter-persistent >/dev/null 2>&1; then netfilter-persistent save >/dev/null 2>&1 || true; fi
  echo "iptables: opened 80, 443"
fi
warn "Also open TCP 80 and 443 in your cloud's firewall (Oracle: VCN Security List; Google Cloud: VPC firewall rule / 'Allow HTTP+HTTPS')."

say "Code in $APP_DIR"
if [ -d "$APP_DIR/.git" ]; then
  git -C "$APP_DIR" pull --ff-only
else
  git clone --depth 1 "$REPO_URL" "$APP_DIR"
fi
cd "$APP_DIR"

say ".env (domain + encryption key)"
if [ ! -f .env ]; then
  ip=$(curl -fsS -4 --max-time 10 https://api.ipify.org || curl -fsS -4 --max-time 10 https://ifconfig.me || true)
  if [ -z "${DOMAIN:-}" ]; then
    [ -n "$ip" ] || { echo "Could not detect the public IP; rerun with DOMAIN=your.domain"; exit 1; }
    DOMAIN="$(echo "$ip" | tr . -).sslip.io"
  fi
  umask 077
  printf 'DOMAIN=%s\nN8N_ENCRYPTION_KEY=%s\n' "$DOMAIN" "$(openssl rand -hex 32)" > .env
  echo "wrote .env with DOMAIN=$DOMAIN (back up .env: losing the key makes saved credentials unreadable)"
else
  echo ".env already exists; keeping it"
fi
DOMAIN=$(grep '^DOMAIN=' .env | cut -d= -f2-)

say "Settings and workflows"
if [ ! -f config/settings.json ]; then
  cp config/settings.example.json config/settings.json
  warn "Created config/settings.json from the example. Edit it (FPO name, phones, sheet ID, WhatsApp IDs, mandis, location), then run: sudo bash deploy/update.sh"
fi
docker run --rm -v "$APP_DIR":/app -w /app node:22-alpine node scripts/build.js >/dev/null
echo "built n8n/workflows/*.json from config/settings.json"

say "Start n8n + Caddy"
docker compose up -d
printf 'waiting for n8n'
for _ in $(seq 1 60); do
  if docker compose exec -T n8n node -e "fetch('http://localhost:5678/healthz').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))" >/dev/null 2>&1; then break; fi
  printf '.'; sleep 3
done
echo

say "Import workflows"
docker compose exec -T n8n n8n import:workflow --separate --input=/files/workflows

cat <<EOF

────────────────────────────────────────────────────────────────────────
Done. n8n: https://$DOMAIN   (the HTTPS certificate can take a minute)

Next:
 1. Open https://$DOMAIN and create the owner account (do this now: the
    first visitor becomes the owner).
 2. Add your API keys (asked for one by one, never shown or saved in plain text):
      sudo bash $APP_DIR/deploy/add-keys.sh
 3. In n8n: add the Google Sheets credential and pick it in the Sheets nodes,
    then activate the three workflows (README, steps 5-7).
 4. WhatsApp webhook URL: https://$DOMAIN/webhook/<WEBHOOK_PATH from settings.json>
After editing config/settings.json:  sudo bash $APP_DIR/deploy/update.sh
────────────────────────────────────────────────────────────────────────
EOF
}

main "$@" </dev/null
