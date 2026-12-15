# Hyderabad BookMyShow monitor

## Run locally without Docker

Install Node.js 24 LTS and Git. From a terminal on Windows, macOS or Linux:

```sh
git clone -b feature/hyderabad-monitor https://github.com/raghav076/ticket-monitoring.git
cd ticket-monitoring
node src/local.js
```

Enter your ntfy topic at the first prompt. It is saved in the ignored .env.local file. No npm install is needed. Keep the terminal open and the computer awake. Stop with Ctrl+C. Use one worker at a time. The local database is data/monitor.db, separate from any Docker volume. The first successful baseline is silent.

Use `node src/local.js once` for a single cycle with the continuous worker stopped. Use `node src/local.js test` to send a real test without touching SQLite. Other commands include status, checks, shows, history, trigger and backup. An HTTP 403 means access was denied. A completed process alone does not confirm coverage.

You can also use `npm run local`. Existing npm start and npm run check still target the legacy monitor. Local configuration precedence is shell environment, .env.local, .env, then .env.example. The Docker default /data/monitor.db maps to data/monitor.db locally. Override DATABASE_PATH in .env.local for another location.

Deployment candidate. Live availability and URL validation are outstanding. Keep the hourly monitor active until both movies, both cinemas, notification delivery and persistent state have been confirmed on the VM.

Tracks Avengers: Doomsday and Dune: Part Three at ALLU Cinemas, Kokapet and AMB Cinemas, Gachibowli for Dec 17–25 2026 inclusive. The worker starts immediately, skips past dates and stops polling at midnight IST on Dec 26. It stays idle for health checks. No inbound ports. This service uses Node 24 built-ins and the existing BookMyShow parser. The older single-date npm commands are separate. See [historical documentation](docs/legacy.md). Do not run both workers for the same alerts.

## First deployment

On a VM with Git, curl and Docker Compose v2, clone this branch and run the installer from the checkout.

```sh
git clone -b feature/hyderabad-monitor https://github.com/raghav076/ticket-monitoring.git
cd ticket-monitoring
./deploy.sh
```

Enter the topic when prompted. On Ubuntu with sudo access, use `INSTALL_DOCKER=1 ./deploy.sh` to authorize installation if needed. Other distributions need Docker Engine and Compose v2 installed first. Use sudo for Docker commands if the account lacks daemon access. The installer keeps existing .env files. Use a separate checkout for migration. Stop if a legacy .env is present and configure a fresh one from .env.example in the new checkout. Never commit tokens or your topic. Anyone who knows a public topic can read or publish to it. Use a protected topic and NTFY_TOKEN where available.

The installer runs offline tests, starts one worker, reads the shared SQLite heartbeat from a second container, and sends a real labelled test even when automatic alerts are disabled. Health measures process liveness and SQLite integrity. Check coverage separately. A healthy container can be blocked by BookMyShow.

## Operations

Run these in the checkout. Prefix Docker commands with sudo if necessary.

```sh
docker compose start
docker compose stop
docker compose restart
docker compose logs -f --tail 80
./healthcheck.sh
docker compose exec monitor node src/service.js trigger
docker compose run --rm monitor node src/service.js test
docker compose exec monitor node src/service.js shows
docker compose exec monitor node src/service.js history
docker compose exec monitor node src/service.js checks
docker compose exec monitor node src/service.js status
docker compose exec monitor node src/service.js backup
docker compose cp monitor:/data/monitor.db.bak ./monitor.db.bak
./update.sh
```

Trigger queues a cycle after the current one and respects backoff. Checks show the last successful Unix time in milliseconds, or NULL before baseline. Show data is JSON. Present=0 retains historical identity. History records delivery attempts and ntfy receipts. Use one replica per volume. Never run compose down with -v. To recover, stop the worker and preserve all database files including WAL before replacing them. For default paths and a known good backup in the volume.

```sh
docker compose stop
docker compose run --rm --no-deps monitor node -e 'const db=new (require("node:sqlite").DatabaseSync)("/data/monitor.db.bak",{readOnly:true}); if(db.prepare("PRAGMA integrity_check").get().integrity_check!=="ok")process.exit(1)'
docker compose run --rm --no-deps monitor sh -ec 'cd /data; dir=before-restore-$(date +%s); mkdir "$dir"; for f in monitor.db monitor.db-wal monitor.db-shm; do if test -f "$f"; then mv "$f" "$dir/"; fi; done; cp monitor.db.bak monitor.db'
docker compose up -d
```

Restoring an old backup may repeat events after its snapshot. Keep backups off the VM. The update script backs up the running service before a fast-forward pull.

## Verification and limits

* The public Hyderabad explore page supplies candidate event links. Optional AVENGERS_EVENTS and DUNE_EVENTS accept comma-separated slug/ETcode pairs from official movie links. The previous configuration contains avengers-doomsday-3d/ET00526289. This has not been revalidated and may only cover 3D. Include every variant when overriding discovery.
* Requests use ordinary HTTP fetch over HTTPS. No impersonation, seat selection or purchase. Respect site terms. Stop if access is denied. HTTP 403 triggers at least an hour of backoff. Rate limits honor Retry-After. A 60 second cycle is a target. Extra variants, network delays and throttling extend it.
* Validate the returned event, title, date, venue names and IDs against official listings before relying on alerts. ALLU_ID and AMB_ID optionally constrain exact normalized name matches. The worker pins observed IDs. The verified state requires both IDs and a successful cycle for all active combinations. Check the returned language and format variants manually. Discovery can miss client-rendered links. Undeclared truncation, venue renames and stale data without cache signals may escape detection. A valid list with other venues can establish an empty baseline. Missing widgets or no venue cards fail closed.
* Bookable requires an explicit positive seat tier, a session ID and an enabled showtime redirect. This is listing evidence only. The click target is the dated movie booking page, not a seat hold. Some fields may be unknown. Compare a real positive listing and its link on the VM before cutover. No language or format filter is applied.
* Baselines are silent and independent. JSON files and provisional ChatGPT observations are never imported. Disappearance alone does not rearm a show. Pending notifications retry on fresh confirmation. An interrupted acknowledgement can duplicate a POST. Provider session ID changes can look like new shows.
* Run node --test with Node 24. Automated fixtures do not establish live availability. Enable GitHub Actions on the fork. CI builds AMD64 and ARM64 and attempts GHCR publication on main pushes with packages write permission. VM updates are manual.

## GitHub Actions trial

The feature branch runs a silent trial when the workflow itself changes. A failed coverage check is intentional when the source blocks access. On main, use manual dispatch first. Configure Actions secret NTFY_TOPIC and optionally NTFY_TOKEN. Only enable the repository variable MONITOR_ENABLED=true after confirming access. Scheduled checks target every five minutes during December 12–25 UTC and can be delayed. The worker enforces the IST cutoff. Disable the variable after expiry.

The public repository exposes workflow logs and downloadable SQLite snapshots (show metadata, timestamps, delivery IDs, no credentials). Each run restores the last branch snapshot and uploads a replacement with 14-day retention. Lost snapshots reset baselines. Use only one deployment at a time to prevent duplicate alerts.
