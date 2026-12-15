#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
source /etc/os-release
echo "$PRETTY_NAME $(uname -m)"
case "$(uname -m)" in x86_64|aarch64) ;; *) exit 1;; esac
free -h
df -h .
awk '/MemAvailable/ {exit ($2<160000)}' /proc/meminfo
df -Pk . | awk 'NR==2 {exit ($4<600000)}'
if ! docker compose version; then
  [[ ${INSTALL_DOCKER:-0} == 1 && "$ID" == ubuntu ]] || { echo "Install Docker Engine and Compose v2 or set INSTALL_DOCKER=1 on Ubuntu"; exit 1; }
  sudo apt-get update
  sudo apt-get install -y docker.io docker-compose-v2
  sudo systemctl enable --now docker
fi
if ! docker info >/dev/null 2>&1; then
  sudo docker info >/dev/null
  docker() { sudo docker "$@"; }
fi
umask 077
if [[ ! -f .env ]]; then
  [[ -n ${NTFY_TOPIC:-} ]] || read -rp 'ntfy topic: ' NTFY_TOPIC
  [[ $NTFY_TOPIC =~ ^[a-zA-Z0-9_-]+$ ]]
  sed "s/^NTFY_TOPIC=.*/NTFY_TOPIC=$NTFY_TOPIC/" .env.example > .env
fi
for host in in.bookmyshow.com ntfy.sh; do
  getent hosts "$host" >/dev/null
  curl -sS --max-time 20 -o /dev/null -w "$host HTTP %{http_code}\n" "https://$host/"
done
docker compose config -q
docker compose build
run() { docker compose run --rm -T --no-deps monitor "$@"; }
run node src/service.js validate
run node --test
docker compose up -d --wait --wait-timeout 100
docker compose exec -T monitor node src/service.js health
run node -e 'const {DatabaseSync}=require("node:sqlite"); const db=new DatabaseSync(process.env.DATABASE_PATH,{readOnly:true}); if(!db.prepare("select v from meta where k=?").get("heartbeat"))process.exit(1)'
run node src/service.js test
docker compose ps
docker compose exec -T monitor node src/service.js status
echo 'Container checks passed. Confirm verified coverage with ./healthcheck.sh and docker compose logs -f. Stop with docker compose stop.'
