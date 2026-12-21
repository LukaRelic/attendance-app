# Design

## Context

See `proposal.md` for why. This plan assumes stage 5a is built as its design says:
- Repository: `compose.yaml` with `postgres`, `app`, `caddy` and one-off services in profile `tools` (`retention` reads `/etc/attendance/retention.env` and `DEPLOYMENT`/`RETENTION_ALLOW_PLACEHOLDER` from `compose.env`); `ops/compose`, `ops/run-job`, `ops/caddy/Caddyfile`, `ops/systemd/`, `deploy`, `rollback`; `docs/betrieb/`.
- Server: checkout in `/opt/attendance/app`, secrets in `/etc/attendance/` (root, 700; files 600), state in `/var/lib/attendance/`.
- `ops/run-job <name> <command…>` writes `/var/lib/attendance/status/<name>` (`<unix seconds> <exit code>`) and, on success, `<name>.last-success` (`<unix seconds>`). 5a uses `backup`, `erasure-list`, `restore-test`.
- `/healthz` answers `200 ok` or `503`, is open without the Caddy login, and logs nothing.
- Timers: backup daily 02:30, erasure list every 10 minutes, restore test Sundays 03:30, all Europe/Vienna.

If 5a was built differently, the agent of group 1 reads 5a's handoff notes and says in its own note which name or path changed.

The application's log (Fastify) writes one line per request with method, route and status; `test/http/log-privacy.test.ts` already checks some flows.

## Goals / Non-Goals

**Goals:**
- The owner learns by email, within about 30 minutes, that staging is down or a job stopped working.
- No log or ping holds personal data of residents or staff, or an IP address.

**Non-Goals:**
- Production, production periods, and anything on the checklist in section 6.
- Alerting on slow responses or error rates.

## Decisions

### 1. Retention timer (group 1)

`ops/systemd/attendance-retention.service` (`Type=oneshot`):

```
ExecStart=/opt/attendance/app/ops/run-job retention /opt/attendance/app/ops/compose run --rm retention
```

`ops/systemd/attendance-retention.timer`: `OnCalendar=*-*-* 03:00:00 Europe/Vienna`, `Persistent=true`. 03:00 is after the backup (02:30), so the backup still holds the day's data before retention deletes, and before the reboot window (04:00).

The `retention` service already receives only `RETENTION_DATABASE_URL` (5a). On staging `compose.env` sets `DEPLOYMENT=staging` and `RETENTION_ALLOW_PLACEHOLDER=true`; the retention command refuses the flag elsewhere (5a). The warning comes from the monitoring's `retention` check (section 3), not from the timer.

### 2. Logs (groups 1 and 3)

- **Docker.** `compose.yaml` gets one anchor used by every service:
  ```yaml
  x-logging: &logging
    driver: json-file
    options: { max-size: "10m", max-file: "3" }
  ```
  Size rotation keeps at most 30 MB per container. Containers are recreated at every deploy, which removes their old logs; one-off containers run with `--rm`.
- **Journal.** `ops/host/journald-attendance.conf`, installed to `/etc/systemd/journald.conf.d/attendance.conf`:
  ```
  [Journal]
  MaxRetentionSec=14day
  SystemMaxUse=500M
  ```
  Timer output (job lines, which hold no personal data) goes to the journal.
- **Caddy.** The Caddyfile's global block gets `log { level ERROR }`. There is still no `log` directive inside the site, so no access log.
- **PostgreSQL.** Unchanged from 5a (`terse`, no statements). Its default `log_line_prefix` holds no client address, and `log_connections` stays off.
- **App log test (group 3).** Extends `test/http/log-privacy.test.ts` with one test: an app with `TRUST_PROXY=1`; a successful login sent with `X-Forwarded-For: 203.0.113.9`; a failed login with a wrong password from `203.0.113.10`; an administrator creating an account with an existing username. The captured log must not contain either username, either password, the session token, the CSRF token, `203.0.113.9`, `203.0.113.10` or `127.0.0.1`. If it does, group 3 fixes the logging, not the test.
- **Check on staging (guide).** `docs/betrieb/wartung.md` gives one command that searches `ops/compose logs` and the last day's journal for IPv4 and IPv6 address patterns and for the seed's usernames, and says what to do on a hit: report it in an issue without pasting the log line.

### 3. Monitoring (group 2)

**Checks and thresholds:**

| Check (ping name) | Success when | Why this threshold |
|---|---|---|
| `healthz` | `GET https://<SITE_ADDRESS>/healthz` answers 200 with body `ok` within 10 s; one retry after 30 s | Through Caddy and DNS, as a person would; the retry rides out a deploy |
| `disk` | The file system holding `/var/lib/attendance` has at least 15 % and at least 3 GB free | Leaves room for a day of logs, a dump and an image build |
| `certificate` | The certificate presented on port 443 for `SITE_ADDRESS` is valid for at least 14 more days | Caddy renews about 30 days before expiry; under 14 means renewal has failed for two weeks |
| `backup` | `backup.last-success` is at most 26 hours old | Daily at 02:30, plus 2 hours slack |
| `retention` | `retention` status has exit code 0 and `retention.last-success` is at most 26 hours old | Daily at 03:00, plus slack |
| `restore-test` | `restore-test` status has exit code 0 and `restore-test.last-success` is at most 8 days old | Weekly, plus one day |

A missing status file is a failure ("noch nie gelaufen"). Time comes from the server clock; the guide enables `systemd-timesyncd`.

**`ops/monitor.ts`** (Node 24, no dependency), with pure functions for the decisions and thin input/output around them:

```ts
export type CheckName = 'healthz' | 'disk' | 'certificate' | 'backup' | 'retention' | 'restore-test';
export interface CheckResult { name: CheckName; ok: boolean; reason: string }  // reason: German, no data
export interface Inputs {
  now: number;                                   // unix seconds
  health: { status: number; body: string } | { error: string };
  disk: { freeBytes: number; totalBytes: number };
  certificateValidTo: number | { error: string }; // unix seconds
  status: Record<'backup' | 'retention' | 'restore-test', { finishedAt: number; exitCode: number } | null>;
  lastSuccess: Record<'backup' | 'retention' | 'restore-test', number | null>;
}
export function evaluate(inputs: Inputs): CheckResult[];
export function pingUrl(base: string, key: string, name: CheckName, ok: boolean): string; // <base>/<key>/<name>[/fail]
```

- Inputs: `fetch` for `/healthz`; `fs.statfs` on `/status`; `tls.connect({ servername })` and `getPeerCertificate().valid_to`; status files from `/status` (mounted read-only).
- Pings: `POST` with an empty body and `User-Agent: attendance-monitor`, 10-second limit, up to 2 retries. All six pings are sent every run, success or failure.
- Output: one line per check, `<name> ok` or `<name> FEHLER: <reason>`. It never prints the ping key or URL; a failed ping prints `<name>: Ping fehlgeschlagen (<HTTP status or error code>)`. Exit code 0 when all pings were sent, 1 otherwise (a check failure is reported to the service, not through the exit code).
- Environment: `MONITOR_SITE_ADDRESS` (from `compose.env`), `MONITOR_PING_BASE` (default `https://hc-ping.com`), `MONITOR_PING_KEY` (from `/etc/attendance/monitor.env`), `MONITOR_STATUS_DIR` (default `/status`). Tests point these at local servers and temporary directories.

**`ops/run-monitor`** (bash): `docker run --rm --network host --read-only --env-file /etc/attendance/monitor.env -e MONITOR_SITE_ADDRESS=… -v /var/lib/attendance/status:/status:ro -v /opt/attendance/app/ops/monitor.ts:/monitor.ts:ro node:24-bookworm-slim@<digest as in Dockerfile> node /monitor.ts`. If Docker itself is broken, no pings arrive and the service warns about silence.

**Timer:** `ops/systemd/attendance-monitor.timer`, `OnCalendar=*:0/15`, `Persistent=false`; the service runs `ops/run-monitor`.

**Check service candidate: Healthchecks.io.** Each check gets a "period" of 15 minutes and a "grace time" of 15 minutes, so a warning comes at most about 30 minutes after the last ping; `healthz` and `disk` could use shorter grace, but one setting is simpler for a beginner. Pings use the project's ping key and the check's slug (`https://hc-ping.com/<ping-key>/<name>`, `/fail` for failure), so the server holds one secret. Warnings go by email to the owner.

What the service receives: the check name (in the URL), the time, success or failure, and unavoidably the server's IP address and the user agent of the request. No body. None of that is personal data of residents or staff. The owner's email address is stored by the service.

To check (all **nicht geprüft**, 2026-12-21; owner step 1):
- Hosting location and company: https://healthchecks.io/about/ (operated from the EU, servers in Germany — **nicht geprüft**).
- Data-processing agreement and privacy: https://healthchecks.io/privacy/ and https://healthchecks.io/terms/ (a DPA is offered — **nicht geprüft**).
- Price: https://healthchecks.io/pricing/ (a free plan with at least 20 checks and email warnings — **nicht geprüft**).
- Ping API (slugs, `/fail`): https://healthchecks.io/docs/http_api/

If the owner picks another service, only `MONITOR_PING_BASE` and `pingUrl` change; it must accept a success and a failure ping per check by URL and warn on silence.

### 4. Updates and restarts (group 4)

- **`unattended-upgrades`.** `ops/host/52attendance-unattended-upgrades`, installed to `/etc/apt/apt.conf.d/`:
  ```
  Unattended-Upgrade::Automatic-Reboot "true";
  Unattended-Upgrade::Automatic-Reboot-Time "04:00";
  Unattended-Upgrade::Remove-Unused-Dependencies "true";
  ```
  Ubuntu's default configuration already limits it to security updates and runs it daily. The guide sets the time zone with `timedatectl set-timezone Europe/Vienna`, so 04:00 is local time and matches the timers.
- **Restarts.** `restart: unless-stopped` for `postgres`, `app` and `caddy` in `compose.yaml` (group 1, which already edits that file), and the Docker service enabled at boot (Ubuntu's default). Timers have `Persistent=true` (5a), so a run missed during a reboot starts afterwards.
- **Rebuild on deploy.** `deploy` step 5 becomes `ops/compose build --pull --no-cache app backup`. `--pull` has no effect on digests (the pinned base is used) but fetches it if missing; `--no-cache` reinstalls the backup image's Debian packages and the app's npm packages from the lock file.
- **Dependabot.** The owner adds the file in the proposal. Dependabot's pull requests go through CI like any other; deploying them stays manual.

### 5. Packaging test additions (groups 1 and 4)

`test/unit/packaging.test.ts` gains: every service uses `*logging`; `postgres`, `app` and `caddy` have `restart: unless-stopped`; the Caddyfile has `level ERROR` in a global `log` block and still no site-level `log`. `test/unit/ops-scripts.test.ts` covers `ops/run-monitor` and checks that `deploy` builds with `--no-cache`. A unit-file test checks both new timers' `OnCalendar` values and that each service runs through `ops/run-job` (retention) or `ops/run-monitor`.

### 6. `docs/vor-produktion.md` (group 5)

German. One table: item, who decides or does it (role, not name), status ("offen"), and where it is documented. At least:

1. Every retention period decided by management and approved by a migration; no placeholder left; `RETENTION_ALLOW_PLACEHOLDER` unset.
2. Data-processing agreements signed with Hetzner (server and storage), the check service, and any other processor.
3. Decision on the data protection impact assessment, and the assessment done if needed.
4. Legal basis and purpose for each kind of data; information for residents and, for minors, their parents (stage 4b items).
5. Who holds which credential: server SSH access, `sudo`, the `postgres` password, each role's password, the storage keys, the `age` private key, the Caddy users, the check-service account; how access is recorded and withdrawn; a second person for the private key.
6. Backup period and log periods for production; whether 14 days fits; what the erasure page says.
7. Whether the 10-minute gap in the erasure list is acceptable; whether IP addresses may be logged.
8. A new server and a new storage project with no staging data; new passwords and keys, none reused from staging; `DEPLOYMENT=production`; staging's seed data never copied.
9. Whether the server's disk must be encrypted at rest (5a open item).
10. Whether the Caddy login stays in front of production, and how residents and staff log in then.
11. A restore drill done on the production set-up before go-live, and its date.
12. The owner's explicit written permission for production and real data (`docs/requirements.md`, "Operation").
13. Everything still open in the "Needed from the owner" sections of stages 1–5.

The document says it isn't legal advice and doesn't claim compliance.

## Risks / Trade-offs

Security and privacy risks, how each is handled and where it is tested:

- [The check service learns something about the people in the app] → Pings carry only a name and success or failure; no body. Tested by the monitor tests with a local server that records every request (group 2).
- [The ping key leaks and someone sends false "ok" pings] → Key only in `monitor.env` (600), never printed. A false "ok" can hide a failure; accepted for staging. Tested that output never contains it (group 2).
- [The server's IP address is visible to the check service] → It is the server's, not a person's. Stated in the guide.
- [Logs hold IP addresses or usernames] → No access logs, Caddy errors only, app log tested (group 3), staging search command in the guide.
- [Caddy's error log still holds an address, e.g. a failed certificate order] → Possible at error level; the guide's search finds it; open item 5 decides whether that is acceptable.
- [Docker logs older than 14 days on a quiet server] → Rotation is by size; containers are recreated at each deploy. Accepted for staging; the checklist asks for production log periods.
- [An automatic reboot happens during use] → At 04:00, outside the 20:00 check; services restart on their own (tested on staging by the guide's reboot step).
- [An update breaks the server] → Security updates only; the monitor warns within 30 minutes.
- [A Dependabot update is merged automatically by the agent-review workflow] → Owner step 3 asks the owner to check and decide. Deploys stay manual either way.
- [Warnings go unnoticed] → Email only; accepted for staging. The checklist asks who receives warnings in production.
- [Retention deletes data before it is backed up] → Backup 02:30, retention 03:00.

## Migration Plan

1. Groups 1–4 add files and small changes to 5a's files; group 5 writes the checklist.
2. The owner does steps 1–4 of "Needed from the owner", then deploys with `./deploy <commit>` and installs the new units and host files as `docs/betrieb/wartung.md` says.
3. Rollback: disable the two new timers and remove the host files; `./rollback` for the Compose changes.

## Open Questions

None that change the specs, the approach or the task breakdown. If the owner picks another check service in step 1, only section 3's URLs and `MONITOR_PING_BASE` change.
