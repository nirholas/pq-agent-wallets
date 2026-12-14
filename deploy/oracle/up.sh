#!/usr/bin/env bash
# Builds and (re)starts pq-agent-wallets on the Oracle VM.
#   sudo bash /opt/pq-agents/up.sh [git ref]
# Layout: /opt/pq-agents/{src,data,app.env}. app.env holds BUNDLER_PRIVATE_KEY=0x... (chmod 600)
# and optionally BSC_RPC_URLS. The container joins the Docker network the Cloudflare
# tunnel connector runs on (NETWORK_NAME, default three-ws) and is reached as
# http://pq-agents:8787. No inbound ports are opened. TRUST_PROXY=cloudflare makes the
# server rate-limit by CF-Connecting-IP, which only the tunnel can set.
set -euo pipefail
ROOT=/opt/pq-agents
REF="${1:-main}"
NETWORK_NAME="${NETWORK_NAME:-three-ws}"
REPO="${REPO:-https://github.com/nirholas/pq-agent-wallets.git}"

[ -f "$ROOT/app.env" ] || { echo "missing $ROOT/app.env"; exit 1; }
mkdir -p "$ROOT/data"
chown 1000:1000 "$ROOT/data"
if [ ! -d "$ROOT/src/.git" ]; then git clone "$REPO" "$ROOT/src"; fi
git -C "$ROOT/src" fetch --depth 1 origin "$REF"
git -C "$ROOT/src" checkout -q --detach FETCH_HEAD
COMMIT=$(git -C "$ROOT/src" rev-parse --short HEAD)

docker build -t "pq-agents:$COMMIT" "$ROOT/src"
docker network inspect "$NETWORK_NAME" >/dev/null 2>&1 || docker network create "$NETWORK_NAME"
docker rm -f pq-agents >/dev/null 2>&1 || true
docker run -d --name pq-agents --restart unless-stopped \
  --network "$NETWORK_NAME" --memory 512m \
  --env-file "$ROOT/app.env" -e NETWORK=bsc-mainnet \
  -e TRUST_PROXY=cloudflare \
  -v "$ROOT/data:/data" \
  "pq-agents:$COMMIT"

for i in $(seq 1 30); do
  if docker exec pq-agents node -e "fetch('http://127.0.0.1:8787/healthz').then(r=>r.json()).then(j=>{console.log(JSON.stringify(j));process.exit(j.ok?0:1)}).catch(()=>process.exit(1))"; then
    echo "pq-agents $COMMIT healthy"; exit 0
  fi
  sleep 2
done
docker logs --tail 50 pq-agents
echo "pq-agents $COMMIT failed its health check"; exit 1
