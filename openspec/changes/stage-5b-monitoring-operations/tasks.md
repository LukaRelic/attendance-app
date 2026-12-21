# Tasks

Each group is one issue and one pull request. Read `proposal.md`, `design.md` and `specs/` first, and the 5a plan's design sections 8 and 10 with the handoff notes of its groups. Section numbers below refer to this plan's `design.md`. Start no group before stage 5a's groups 4, 5 and 7 are merged. No group adds an npm dependency, changes `.github/`, deploys anything, or uses real data. Never print or commit a secret such as the ping key.

## 1. Retention timer, logs and restarts

Agent: copilot
Depends on: none

- [ ] 1.1 Add `ops/systemd/attendance-retention.service` and `.timer` (design section 1); verify by a new `test/unit/systemd-units.test.ts` that the timer has `OnCalendar=*-*-* 03:00:00 Europe/Vienna` and `Persistent=true`, and the service runs `ops/run-job retention` with `ops/compose run --rm retention`, and by `systemd-analyze verify` if available
- [ ] 1.2 Add the `x-logging` anchor to every service and `restart: unless-stopped` to `postgres`, `app` and `caddy` in `compose.yaml`, and the global `log { level ERROR }` block to `ops/caddy/Caddyfile` (sections 2 and 4); verify by the packaging test additions of section 5
- [ ] 1.3 Add `ops/host/journald-attendance.conf` (section 2); verify by a test that it sets `MaxRetentionSec=14day` and `SystemMaxUse=500M` under `[Journal]`
- [ ] 1.4 Start `docs/betrieb/wartung.md` in German: installing the journald file, enabling the retention timer, reading its status file, the staging log search command of section 2 and what to do on a hit; run `npm run check`

## 2. Monitoring

Agent: claude
Depends on: 1

- [ ] 2.1 Add `ops/monitor.ts` with `evaluate` and `pingUrl` (design section 3); verify by unit tests with fixed inputs for every row of the thresholds table on both sides of each threshold (for example a backup 25 h 59 min and 26 h 1 min old, 15 % and 14.9 % free, 14 and 13 days of certificate), a missing status file, a non-zero exit code with a recent success, and a `/healthz` that answers 503 or `nicht ok`
- [ ] 2.2 Add the input and ping code to `ops/monitor.ts`; verify by tests that run it against local servers (an HTTP `/healthz`, a TLS server with a self-signed certificate for an invented name committed under `test/fixtures/`, and a ping server that records every request) and a temporary status directory: six pings per run with the right name and `/fail` suffix, every ping a `POST` with an empty body, no other request, the `/healthz` retry after a first failure (with the wait shortened by a test variable), exit code 1 when the ping server is down, and no output line containing the ping key
- [ ] 2.3 Add `ops/run-monitor` and `ops/systemd/attendance-monitor.service` and `.timer` (section 3); verify by the ops script test (syntax, `set -euo pipefail`, no echoed secret names) and the unit-file test (`OnCalendar=*:0/15`, service runs `ops/run-monitor`)
- [ ] 2.4 Write `docs/betrieb/ueberwachung.md` in German: what each check means and its threshold, setting up the six checks at the service with period and grace time, putting the ping key into `/etc/attendance/monitor.env` without showing it, a test warning by stopping the app once, what the service receives, and the sources from section 3 marked "nicht geprüft"; run `npm run check`

## 3. Application log test

Agent: copilot
Depends on: none

- [ ] 3.1 Add the test of design section 2 to `test/http/log-privacy.test.ts`; verify that the captured log after a proxied login, a failed login and a duplicate-username attempt contains neither username, neither password, no session or CSRF token, and none of `203.0.113.9`, `203.0.113.10` and `127.0.0.1`; if it finds any, fix the logging in `src/` with that test as proof, never the test; run `npm run check`

## 4. Updates and rebuilds

Agent: copilot
Depends on: 1, 2

- [ ] 4.1 Add `ops/host/52attendance-unattended-upgrades` (design section 4); verify by a test that it sets `Automatic-Reboot "true"` and `Automatic-Reboot-Time "04:00"`
- [ ] 4.2 Change `deploy` step 5 to `ops/compose build --pull --no-cache app backup` (section 4); verify by the ops script test that `deploy` contains that build command and still passes its other checks
- [ ] 4.3 Add to `docs/betrieb/wartung.md`: time zone and `systemd-timesyncd`, installing and checking `unattended-upgrades`, a test reboot and how to see that the services came back, and the Dependabot file from the proposal with how its pull requests are deployed by hand; run `npm run check`

## 5. Production checklist and integration check

Agent: claude
Depends on: 1, 2, 3, 4

- [ ] 5.1 Write `docs/vor-produktion.md` in German with every item of design section 6, each with the role that decides or does it, status "offen" and a link to where it is documented, and the note that it is no legal advice and claims no compliance; verify by a reviewer reading it against the "Needed from the owner" sections of stages 1–5
- [ ] 5.2 Link `docs/vor-produktion.md`, `docs/betrieb/ueberwachung.md` and `docs/betrieb/wartung.md` from the README, check that every path, unit name, status file name and command in them matches the code, and record in the handoff note that the proposal's open items 1–8 are unchanged; run `npm run check`

## Workflow follow-up

- The owner does "Needed from the owner" steps 1–5 in `proposal.md` and deploys with `./deploy <commit>`.
- Archive the change after all groups are merged and the owner has received one test warning.
