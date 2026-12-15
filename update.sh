#!/bin/sh
set -eu
cd "$(dirname "$0")"
docker compose exec -T monitor node src/service.js backup
git pull --ff-only
exec ./deploy.sh
