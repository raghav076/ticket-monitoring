#!/bin/sh
set -eu
docker compose exec -T monitor node src/service.js health
docker compose exec -T monitor node src/service.js status
