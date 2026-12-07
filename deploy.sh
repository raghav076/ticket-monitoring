#!/usr/bin/env bash
set -Eeuo pipefail
umask 077
cd -- "$(dirname -- "${BASH_SOURCE[0]}")"
trap 'echo "Deployment stopped at line $LINENO. Review the error above." >&2' ERR
command -v sudo >/dev/null
if ! command -v docker >/dev/null; then
  sudo apt-get update
  sudo apt-get install -y docker.io
fi
sudo systemctl enable --now docker
d() { sudo docker "$@"; }
echo "Running tests..."
d run --rm -v "$PWD:/app:ro" -w /app node:22 sh -ec 'cp -R /app /tmp/project; cd /tmp/project; npm ci; npm test'
d build -t doomsday-monitor:local .
if [[ ! -f .env ]]; then
  read -rsp 'Enter your private ntfy.sh topic (32+ random letters/numbers): ' topic
  echo
  [[ "$topic" =~ ^[a-zA-Z0-9_-]{32,64}$ ]] || { echo "Invalid topic"; exit 1; }
  sed -e "s/^NTFY_TOPIC=.*/NTFY_TOPIC=$topic/" -e 's|^STATE_PATH=.*|STATE_PATH=/data/state.json|' .env.doomsday.example > .env
  unset topic
fi
chmod 600 .env
echo "Checking BookMyShow without changing baseline..."
d run --rm --env-file .env --entrypoint node doomsday-monitor:local --input-type=module -e '
import {loadConfig} from "./src/config.js";
const c=loadConfig();
if(c.proxyUrl) throw Error("Proxy not supported by this deployment");
if(Date.now()>=Date.parse(c.expiryUtc)) throw Error("Target date expired");
for(const p of c.providers){
 const result=await p.module.check(c,p,c.targetDate);
 if(result.kind!=="open") throw Error("Expected existing listings; verify event and date");
 const ex=p.module.extract(result.data,c,p);
 if(!ex.matched.length) throw Error("No matching cinema sessions; verify venue filter");
 console.log("Matched sessions:",ex.matched.length);
 for(const s of ex.matched) console.log(s.time,s.cinema,s.format,s.bookable);
}'
echo "Sending ntfy test..."
d run --rm --env-file .env --entrypoint node doomsday-monitor:local --input-type=module -e '
import {loadConfig} from "./src/config.js";
import {notify} from "./src/monitor.js";
await notify(loadConfig(),{title:"Doomsday monitor test",priority:"5",tags:"movie_camera",body:"Cloud notification test. Monitoring has not started yet."});'
read -rp 'Did the notification arrive on your iPhone? [y/N] ' answer
[[ "$answer" =~ ^[yY]$ ]] || { echo "Stopped: verify ntfy subscription."; exit 1; }
d volume create doomsday-monitor-data >/dev/null
if d container inspect doomsday-monitor >/dev/null 2>&1; then
  d rm -f doomsday-monitor >/dev/null
fi
d run -d --name doomsday-monitor --restart unless-stopped --env-file .env -e STATE_PATH=/data/state.json -v doomsday-monitor-data:/data --log-opt max-size=10m --log-opt max-file=3 doomsday-monitor:local
sleep 5
d logs --tail 30 doomsday-monitor
echo "Check status with: sudo docker logs -f doomsday-monitor"
