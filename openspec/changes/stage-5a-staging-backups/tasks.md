# Tasks

Each group is one issue and one pull request. Read `proposal.md`, `design.md` and `specs/` first. Section numbers refer to `design.md`. No group adds an npm dependency, changes `.github/`, deploys anything, or uses real data. Use invented names only (design section 7 lists them). Never print or commit a secret, also not in tests or handoff notes.

## 1. Deployment setting and health check

Agent: copilot
Depends on: none

- [ ] 1.1 Add `Deployment`, `readDeployment` and `config.deployment` to `src/config.ts` (design section 2); verify by unit tests that unset gives `production`, `staging` and `production` are accepted, and `test` or `Staging` throws an error naming `DEPLOYMENT`
- [ ] 1.2 Add the banner to `layout.eta`, `render()`, `common.json` and `app.css` (section 2); verify by HTTP tests that `/login`, a logged-in page and a 404 error page show "Testsystem, nur erfundene Daten" with `DEPLOYMENT=staging` and not with `DEPLOYMENT` unset or `production`, and that the existing e2e layout checks still pass
- [ ] 1.3 Add `X-Robots-Tag` and `/robots.txt` for staging (section 2); verify by HTTP tests that on staging every tested response carries `X-Robots-Tag: noindex, nofollow` and `/robots.txt` answers 200 `text/plain` with `User-agent: *` and `Disallow: /` without login, and that with `DEPLOYMENT` unset no response carries the header and `/robots.txt` answers 404
- [ ] 1.4 Add `src/http/health.ts` with `/healthz` (section 3); verify by HTTP tests that it answers 200 `ok` with `no-store` and no cookie, that with a pool whose query never answers it answers 503 with an empty body in under 3 seconds, that a pool that errors gives 503 with no error text, and that ten requests add no captured log line and no audit entry
- [ ] 1.5 Refuse `RETENTION_ALLOW_PLACEHOLDER=true` outside staging in `src/cli/retention.ts` and add `DEPLOYMENT: 'staging'` to the existing CLI tests that set the flag, without changing their assertions (section 2); verify by CLI tests that the flag with `DEPLOYMENT` unset or `production` exits 1 with the new message before anything is deleted, and with `staging` behaves as before
- [ ] 1.6 Add `DEPLOYMENT` to `.env.example` and a README section on `DEPLOYMENT`, the banner, `noindex` and `/healthz`; run `npm run check`

## 2. Backup role, re-erasure and `restore:finish`

Agent: claude
Depends on: 1

- [ ] 2.1 Add `attendance_backup`, the `pg_read_all_data` grant and its pre-check to `src/db/rights.ts` and `src/db/roles.ts` (design section 4); verify by database tests with generated role names that five roles are created, the backup role can log in with `passwords: true` and is a member of `pg_read_all_data` and of nothing else, and that an administrator without `ADMIN OPTION` on `pg_read_all_data` gets `MissingGrantRightError` with no role created
- [ ] 2.2 Add `--rotate` and `ADMIN_DATABASE_URL` to `src/cli/db-roles.ts`, and the grant to the existing non-superuser test's set-up (section 4); verify by CLI tests that `--rotate attendance_app` prints a password that logs in while the old one no longer does and no other role changed, that `--rotate attendance_purger`, an unknown role and a missing role exit 1 with nothing changed, that `ADMIN_DATABASE_URL` works without an argument, that neither or both exit 1, and that no output contains the URL
- [ ] 2.3 Extend the rights test for `attendance_backup` (section 4); verify that it has `SELECT` and no other right on every table, no `EXECUTE` on any function of the schema, and that as `attendance_backup` `INSERT`, `UPDATE`, `DELETE` and `TRUNCATE` on every table and `CREATE TABLE` fail with nothing changed
- [ ] 2.4 Add `migrations/0009_restore_erasure.sql` with `cli:restore` and `reerase_accounts`, and `cli:restore` in `src/audit/audit.ts` (section 5); verify by database tests through `retentionPool` that it erases a deactivated resident, an active resident, an active educator (who becomes a `geloescht-` placeholder with `deactivated_at` set) and an active last administrator, skips unknown and already erased IDs, writes one `account.erased` per erasure with `cli:restore` and only the role, raises `AR004` while another session holds the retention lock, and that `attendance_app` and `attendance_backup` may not call it
- [ ] 2.5 Add `src/db/rights-check.ts` (section 6); verify by database tests that a fresh test schema has no differences, and that granting `DELETE` on `residents` to `attendance_app`, granting `SELECT` on a table to `attendance_retention`, and creating an extra table as the owner each give exactly the expected difference
- [ ] 2.6 Add `src/restore/finish.ts` and `src/cli/restore-finish.ts` with the `restore:finish` script (section 6); verify by tests that a list with a username line exits 1 naming only the line number with nothing erased, that a valid list re-erases, runs retention and reports rights in order, that a rights difference exits 1 naming table, role and right, that the placeholder rules of `npm run retention` apply, and that no output contains the URL, a list line or a seeded name
- [ ] 2.7 Add `ops/backup/manifest.sql` and `ops/backup/erasure-list.sql` (section 6); verify by database tests run as `attendance_backup` that the manifest lists every table of the schema in name order with correct counts, the last migration and a UTC time, and contains no row content, and that the erasure list holds exactly the target IDs of `account.erased` entries of the last 14 days, one per line
- [ ] 2.8 Add `ADMIN_DATABASE_URL` and `BACKUP_DATABASE_URL` to `.env.example` and update the README sections on database roles (five roles, rotation, `ADMIN OPTION` on `pg_read_all_data`) and add one on `restore:finish`; run `npm run check`

## 3. Seed command for staging

Agent: copilot
Depends on: 1

- [ ] 3.1 Add `src/staging/seed.ts`, `src/cli/seed-staging.ts`, the `seed:staging` script and `src/i18n/de/cli.json` texts (design section 7); verify by CLI tests with a test database that `DEPLOYMENT` unset or `production` exits 1 without connecting, that a database with one account exits 1 with nothing created, and that two seeds started at the same moment create the data once
- [ ] 3.2 Verify by CLI and database tests on an empty schema with `DEPLOYMENT=staging` that the command creates the three rooms, six residents, two educators and one administrator from section 7, marks for the three most recent closed check dates, that every account must change its password, that each printed temporary password logs in exactly that account once, and that no temporary password appears in any table or audit entry
- [ ] 3.3 Add a README section on `npm run seed:staging`: staging only, empty database only, passwords printed once, run with `ops/compose run --rm seed`; run `npm run check`

## 4. Container image, Compose and Caddy

Agent: claude
Depends on: 2, 3

- [ ] 4.1 Add `Dockerfile` and `.dockerignore` with digests looked up by `docker buildx imagetools inspect` (design section 8); verify by `docker build` locally or in the agent's environment that the image starts `node src/server.ts` as user 10001 and contains no `test/`, `docs/`, `ops/` or development dependency, and record the command and digests in the handoff note (or, without registry access, say so for owner step 7)
- [ ] 4.2 Add `compose.yaml`, `ops/compose` and `ops/compose.env.example` with the services, networks and `env_file` paths of section 8 (the backup services follow in group 5); add `ops/` to `tsconfig.json` if needed for typechecking `ops/*.ts`; verify by `test/unit/packaging.test.ts` with every check listed in section 8
- [ ] 4.3 Add `ops/caddy/Caddyfile` (section 8); verify by the packaging test's Caddyfile checks and, if Docker is available, by `docker run --rm caddy:2@… caddy validate` on it with a dummy users file
- [ ] 4.4 Add `ops/proxy-check.ts` (section 8); verify by a test that runs it against the test app listening behind a small local Node proxy that replaces `X-Forwarded-For` like Caddy, and sees it pass, and against the app directly with `TRUST_PROXY=1` and no proxy, and sees it fail; and that its output contains no password
- [ ] 4.5 Start `docs/betrieb/staging-einrichten.md` in German with the server layout, `ops/compose`, every Compose service, the secrets table of section 9, adding and removing a Caddy user, and the proxy check with its 15-minute lock-out; run `npm run check`

## 5. Backups, erasure list and weekly restore test

Agent: claude
Depends on: 2, 4

- [ ] 5.1 Add `ops/backup/Dockerfile` and the `backup`, `erasure-list` and `restore-test` services to `compose.yaml` (design sections 8 and 10); verify by the packaging test, extended for the new image (digest, `USER postgres`) and services (only `internal` and `egress` networks, only `backup.env`)
- [ ] 5.2 Add `ops/backup/backup.sh` with the snapshot, `age`, checksum and upload steps and the `predeploy` copy (section 10); verify by `test/unit/ops-scripts.test.ts` (syntax, `set -euo pipefail`, no `set -x`, no echoed secret names) and, in the agent's environment if `age` and Docker are available, by one run with an `rclone` `local` remote instead of S3 (selected only through a test variable) that produces an `age` file whose decrypted content `pg_restore --list` accepts and a manifest whose counts match; record in the handoff note whether that run was possible
- [ ] 5.3 Add `ops/backup/erasure-list.sh` with `--local` (section 11); verify by the script test and by the same local run as 5.2 that the decrypted list equals `erasure-list.sql`'s output
- [ ] 5.4 Add `ops/backup/restore-test.sh` (section 12); verify by the script test and, where Docker is available, by a run on the local target that uploads a `verified: true` manifest, and by a run with a manifest altered on purpose that fails naming the table and both counts and uploads nothing as verified
- [ ] 5.5 Add `ops/run-job` and the three timers and services in `ops/systemd/` (section 10); verify by a test that runs `ops/run-job` with a command exiting 0 and one exiting 3 into a temporary status directory and checks both status files, and by `systemd-analyze verify` on the units if available
- [ ] 5.6 Add the `BACKUP_S3_*` names to `.env.example` and the guide sections on the storage project (object lock, 13-day compliance retention, 13-day lifecycle, trying a delete with the server key), `age-recipient.txt`, and enabling the timers; run `npm run check`

## 6. Restore test in CI

Agent: claude
Depends on: 2

- [ ] 6.1 Add `test/helpers/pg-tools.ts` (design section 15); verify by unit tests that without `PG_TOOLS_CONTAINER` and with an empty `PATH` it fails with the message naming both, that tools older than 17 fail naming the version, and that a failing tool's error shows no password
- [ ] 6.2 Add `test/db/restore.test.ts` (section 15); verify that it passes in CI after the owner added `PG_TOOLS_CONTAINER` (owner step 2), and that it fails, not skips, when the line is missing; if the line isn't there yet, say so in the pull request instead of weakening the test
- [ ] 6.3 Add a README section on running the restore test locally (`PG_TOOLS_CONTAINER` or PostgreSQL 17 client tools); run `npm run check`

## 7. Deploy and rollback

Agent: claude
Depends on: 5

- [ ] 7.1 Add `ops/check-commit.ts` (design section 13); verify by `test/unit/check-commit.test.ts` against a local fake API: `identical` and `behind` with a successful `check` give 0, `ahead` and `diverged` give 2, failed, pending and missing check runs give 3, and HTTP 403 or invalid JSON give 4, each with a German message
- [ ] 7.2 Add `deploy` with the nine steps of section 13; verify by the script test and by a test that runs `deploy` with `compose.env` holding `DEPLOYMENT=production` (through an overridable `ATTENDANCE_ETC` directory) and sees it stop at step 1 without calling Docker or git
- [ ] 7.3 Add `rollback` with the seven steps of section 13, and the deletion of pre-deploy dumps older than 7 days in `backup.sh`; verify by the script test and by a test that `rollback` without `deploy/previous` or without a pre-deploy dump stops before step 2
- [ ] 7.4 Add the guide sections on `./deploy` and `./rollback`: what each step does, what is lost by a rollback, and what to do when a step fails; run `npm run check`

## 8. Guides and integration check

Agent: claude
Depends on: 6, 7

- [ ] 8.1 Write `docs/betrieb/wiederherstellung.md` in German: get the newest backup and erasure list with your read key, check the manifest checksum, decrypt with the private key in `/dev/shm` and delete it afterwards, recreate the database, `db:roles`, `pg_restore` keeping ownership, `restore:finish`, `create-admin` if no administrator is left, start the app, the 10-minute gap and how to compare with the audit log, and the quarterly drill; verify by following it once against a local Compose set-up or by a reviewer reading it step by step against sections 10–13, and say which in the handoff note
- [ ] 8.2 Complete `docs/betrieb/staging-einrichten.md` with the owner steps of section 14 in order, small enough for a beginner, each with the command to type and what should appear, never asking to paste a secret anywhere but into its file or prompt; add `docs/betrieb/hosting-vergleich.md` with section 1's table, sources and "nicht geprüft" marks, and the reason for each outside component
- [ ] 8.3 Link both guides from the README, check that every name, path and command in `docs/betrieb/` matches the code of groups 1–7, and record in the handoff note that the proposal's open items 1–9 and owner items 8a and 8b are unchanged; run `npm run check`

## Workflow follow-up

- The owner works through "Needed from the owner" in `proposal.md` (steps 1–9) and deploys staging with `./deploy <commit>`.
- Plan stage 5b in detail once this plan is approved; it relies on sections 8 and 10.
- Archive the change after all groups are merged and the owner has tried staging.
