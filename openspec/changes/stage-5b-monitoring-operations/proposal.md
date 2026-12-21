# Proposal

## Why

Stage 5 of `docs/requirements.md` covers "Staging environment, backups, monitoring and recovery", and the "Operation" section asks for "monitoring and logging". Stage 5a (`openspec/changes/stage-5a-staging-backups/`) builds the staging server, backups and recovery, but nothing tells the owner when the app is down, a backup is missing or the certificate is about to expire. Retention still runs only by hand, logs grow without limit, and the server isn't updated. The owner settled these points in issue #1 (answers "1a … 12a", in particular 5a, 6a, 11a and 12a) and described this plan in issue #83, task 3. Like 5a, it is for staging only.

This plan builds on the approved 5a plan: its file layout (`ops/`, `/etc/attendance/`, `/var/lib/attendance/`), `ops/compose`, `ops/run-job` and the job status files (5a design sections 8 and 10).

## What Changes

- **Retention timer.** A daily systemd timer runs `npm run retention` through the 5a `retention` service, with `RETENTION_DATABASE_URL` only. Placeholder periods stay allowed only with `DEPLOYMENT=staging`. A non-zero exit leads to a warning.
- **Monitoring.** `ops/monitor.ts`, started every 15 minutes, checks `/healthz` through the public address, free disk space, the certificate's remaining days, the age of the newest backup, the last retention run and the last weekly restore test. For each check it pings an outside check service (candidate: Healthchecks.io), which sends the warning emails. A ping carries only the check's name and success or failure. A missing ping (server down) also leads to a warning. Thresholds are in design section 3.
- **Logs.** Docker logs rotate by size, the system journal keeps 14 days, Caddy's access log stays off and its own log is limited to errors. No names, usernames, passwords or IP addresses in any log. A test checks the app's log output for a login, a failed login and a duplicate username.
- **Updates.** `unattended-upgrades` installs security updates and may reboot at 04:00. Services restart after a reboot. Each deploy rebuilds the images without cache. The exact `.github/dependabot.yml` for weekly `npm`, `docker` and `github-actions` updates is under "Needed from the owner".
- **Checklist.** `docs/vor-produktion.md` in German lists everything that must happen before production and isn't part of stage 5.

### Covered requirements

- Operation: "monitoring and logging", and "Only a staging environment with invented data at first" (the checklist says what production needs).
- Privacy: "Configurable retention periods, secure deletion" (retention runs daily), "Collect as little as possible" (logs and pings without personal data).
- Security: "Secrets only in environment variables or a secret manager" (the ping key lives in a file on the server).

### Left out (smallest version)

- Metrics, dashboards, uptime history, log search or a log server.
- Warnings by SMS, chat or phone. Email only, from the check service.
- A check of the erasure-list job's age. Recommended, but the issue doesn't list it; the owner can ask for it later (one more check of the same kind).
- Automatic deploys of Dependabot's pull requests. Each update is deployed by hand with `./deploy`.
- Production, production retention periods and production log periods. These are on the checklist.
- Automatic reboots at another time, kernel live patching.

Nothing in this plan claims that the application fulfils the GDPR. It builds the measures above and tests them as listed in `tasks.md`.

## Capabilities

### New Capabilities

- `monitoring`: the checks, their thresholds, the pings to the check service and what a ping may contain.
- `logging`: log rotation, the journal period, Caddy's logs, and the ban on personal data in logs.
- `server-maintenance`: security updates with reboots, restart after a reboot, and rebuilding images on deploy.

### Modified Capabilities

- `data-retention`: retention also runs daily on a timer on staging, and a failed run leads to a warning.

## Impact

- New: `ops/monitor.ts`, `ops/run-monitor`, `ops/systemd/attendance-retention.*`, `ops/systemd/attendance-monitor.*`, `ops/host/` (journald, unattended-upgrades), `docs/betrieb/ueberwachung.md`, `docs/betrieb/wartung.md`, `docs/vor-produktion.md`, tests.
- Changed: `compose.yaml` (logging options, restart policies, Caddy log level), `ops/caddy/Caddyfile`, `deploy` (build without cache), `test/unit/packaging.test.ts`, `test/http/log-privacy.test.ts`, `README.md`.
- Outside component: one check service (candidate Healthchecks.io, design section 3).
- No new npm dependency. No change in `.github/` by agents.

## Needed from the owner

Agents may not do these. Never post a secret (such as the ping key) in chat, an issue or the repository.

1. Check the check service's hosting, data-processing agreement and price at the URLs in design section 3, and note the date. If it doesn't fit, name another service before group 2 starts.
2. Create the account at the check service, create the six checks of design section 3 with the period and grace time given there, set your email as the warning address, and put the project's ping key into `/etc/attendance/monitor.env` on the server.
3. Add `.github/dependabot.yml` with exactly this content:
   ```yaml
   version: 2
   updates:
     - package-ecosystem: npm
       directory: /
       schedule:
         interval: weekly
     - package-ecosystem: docker
       directories:
         - /
         - /ops/backup
       schedule:
         interval: weekly
     - package-ecosystem: github-actions
       directories:
         - /
         - /.github/actions/setup
       schedule:
         interval: weekly
   ```
   The `docker` entry updates the digests in `Dockerfile` and `ops/backup/Dockerfile`, but not the `postgres` and `caddy` images in `compose.yaml`. If you want those too, add this fourth entry:
   ```yaml
     - package-ecosystem: docker-compose
       directory: /
       schedule:
         interval: weekly
   ```
   Check whether the agent-review workflow's auto-merge also applies to Dependabot's pull requests, and decide whether it should.
4. Follow `docs/betrieb/wartung.md` once on the server: journald setting, `unattended-upgrades`, time zone, the retention and monitoring timers.
5. Read `docs/vor-produktion.md` and decide who owns each item.

These stay open for management or the data protection officer. This plan lists them and settles none of them:

1. Data-processing agreements with Hetzner (server and storage) and the check service.
2. How long backups and logs are kept in production. Erased data lives in backups until they expire.
3. Who has access to the server, each database credential and the backup private key, and how that access is recorded and withdrawn.
4. Whether a data protection impact assessment is needed. The owner thinks it probably is, because the app records where minors are.
5. Whether IP addresses may be logged anywhere. This plan logs none.
6. Whether the gap of up to 10 minutes in the erasure list is acceptable for production.
7. The retention periods themselves (still placeholders, stage 4b).
8. The open items of stages 3, 4a, 4b and 5a are still open.
