# Proposal

## Why

Stage 5 of `docs/requirements.md` is "Staging environment, backups, monitoring and recovery". The "Operation" section asks for "EU or EEA hosting, HTTPS, secret management, database migrations, secure backups, recovery, monitoring and logging", and says there is "only a staging environment with invented data at first". Stage 4b left backups, their retention, and the credentials of the database roles to this stage. The owner settled stage 5 in issue #1 (answers "1a … 12a") and in issue #83 split it into 5a (this plan: staging, packaging, secrets, backups, recovery, deployment) and 5b (monitoring, retention timer, logs, updates, production checklist).

## What Changes

- **Hosting.** One small Hetzner Cloud server in Germany or Finland runs Docker Compose with the app, PostgreSQL 17 and Caddy, within €20 a month including backups. Design section 1 compares it with Scaleway and Clever Cloud. No price could be checked from here: every figure is marked "nicht geprüft", with its URL. Checking them is the owner's first step.
- **`DEPLOYMENT` variable.** `staging` or `production`, and unset means production. Only `staging` turns on the banner "Testsystem, nur erfundene Daten" on every page, `X-Robots-Tag: noindex` and a `robots.txt` that disallows everything, the seed command, and `RETENTION_ALLOW_PLACEHOLDER`. Staging still runs with `NODE_ENV=production`. **BREAKING** for anyone running retention with placeholders: it now also needs `DEPLOYMENT=staging`.
- **Packaging.** A `Dockerfile` (base images pinned by digest, production dependencies only, `src/`, `migrations/` and the package files, non-root user, read-only file system) and a `compose.yaml` with the app, `postgres:17` and Caddy, plus one-off services for migrations, retention, the seed, restore, role administration, backups, the erasure list and the restore test. PostgreSQL and the app publish no port and sit on an internal network.
- **HTTPS and the access barrier.** Caddy gets Let's Encrypt certificates, redirects HTTP to HTTPS, replaces any incoming `X-Forwarded-For` with the real client address (`TRUST_PROXY=1`), keeps its access log off, and asks for a name and password (`basic_auth`, one bcrypt hash per person, in a file on the server) on every path except `/healthz`.
- **`/healthz`.** Answers `200 ok` or `503` after `SELECT 1` with a short time limit, with no details and no log line.
- **Database roles.** A fifth role, `attendance_backup`, can log in and has only `pg_read_all_data`. `npm run db:roles` creates it; `npm run db:roles -- --rotate <role>` gives a login role a new password and prints it once. The administrator connection can come from `ADMIN_DATABASE_URL` instead of the command line.
- **Secrets.** Each service reads only its own connection string from its own file on the server (`/etc/attendance/<service>.env`, root-owned, `chmod 600`), never from the image, the repository, Compose files or logs. Design section 9 says how each secret is created, stored and replaced.
- **Seed command.** `npm run seed:staging` fills an empty staging database with invented rooms, residents, staff and past checks and prints the temporary passwords once. It refuses outside staging and on a database with users.
- **Backups.** Daily, as `attendance_backup`, with `pg_dump -Fc`, encrypted with `age` to a public key, uploaded to Hetzner object storage in a separate project and location with object lock. A manifest (row counts per table, time, migration) is stored next to each backup. Backups are deleted after at most 14 days.
- **Erasure list.** Every 10 minutes, the account IDs of recent erasures (UUIDs only) are encrypted and copied to the backup storage.
- **Recovery.** A German step-by-step guide. A restore keeps the original ownership. Then `npm run restore:finish` erases every listed account that still exists, through a new database function with the actor label `cli:restore`, runs retention and checks the rights matrix. Only then does the app start. Erasures in the last 10 minutes before a failure can be missed, and the guide says so.
- **Restore tests.** In CI: dump a test schema, erase an account, restore into an empty database, apply the erasure list, compare row counts and the rights matrix. On staging, weekly: restore a fresh backup into a throwaway database and compare it with its manifest (see design section 12 for why this happens before encryption).
- **Deployment.** `./deploy <commit>` over SSH checks with GitHub's public API that the commit is on `main` and passed CI, takes a backup, builds the image on the server, migrates as `attendance_owner`, starts the app and checks `/healthz`, stopping at the first failed step. `./rollback` restores the pre-deploy backup and starts the previous image. Migrations only go forward. No deploy key and no change in `.github/`.

### Covered requirements

- Operation: "EU or EEA hosting, HTTPS, secret management, database migrations, secure backups, recovery". "Only a staging environment with invented data at first."
- Security: "HTTPS for all production traffic, and sensitive data encrypted in transit and at rest" (HTTPS, encrypted backups; see "Left out" for the disk), "Secrets only in environment variables or a secret manager".
- Privacy: "Hosting in the EU or EEA, with a data-processing agreement" (the agreement itself is for the owner), "Configurable retention periods, secure deletion" (backups expire, erasures are re-applied after a restore).
- Open questions: "Who may host it, and what may that cost?" (answered in issue #1).

### Left out (smallest version)

Left for stage 5b: monitoring and warnings, the retention timer, log rotation and log checks, automatic security updates, Dependabot, the production checklist.

Left out altogether:
- Production and real data. Nothing in this plan deploys there.
- Encrypting the server's disk. Hetzner Cloud volumes aren't encrypted by default, and encrypting the root disk would need a key at every boot. Backups are encrypted; the live database isn't, at rest. Listed for the production checklist (5b).
- High availability, a second server, replication, point-in-time recovery. A failure can lose up to a day of data.
- Automatic deployment from CI, and a deploy key on GitHub.
- Down-migrations. Rollback restores the database instead.
- A container registry. The image is built on the server.
- Removing erased data from existing backups. They expire within 14 days instead.
- Building the image in CI.

Nothing in this plan claims that the application fulfils the GDPR. It builds the measures above and tests them as listed in `tasks.md`.

## Capabilities

### New Capabilities

- `staging-environment`: the `DEPLOYMENT` variable and what only staging turns on: banner, `noindex`, `robots.txt`, the seed command and placeholder retention periods.
- `health-check`: the `/healthz` endpoint.
- `server-deployment`: the container image, Compose services and networks, Caddy (HTTPS, forwarded address, access barrier, no access log), secrets in files on the server, and `./deploy` and `./rollback`.
- `backups`: daily encrypted backups with manifests, their storage and lifetime, the erasure list and the weekly restore test on staging.
- `restore`: restoring a backup, re-applying erasures, running retention, checking the rights matrix, and the restore test in CI.

### Modified Capabilities

- `database-roles`: a fifth role `attendance_backup` that only reads, password rotation, the administrator connection from `ADMIN_DATABASE_URL`, and the right needed to grant `pg_read_all_data`.
- `data-retention`: placeholder periods need `DEPLOYMENT=staging` as well as `RETENTION_ALLOW_PLACEHOLDER=true`.
- `audit-log`: the actor label `cli:restore` for erasures re-applied after a restore.

## Impact

- New: `Dockerfile`, `.dockerignore`, `compose.yaml`, `deploy`, `rollback`, `ops/` (Caddy, backup image and scripts, systemd units, helper scripts), `migrations/0009_restore_erasure.sql`, `src/cli/seed-staging.ts`, `src/cli/restore-finish.ts`, `src/restore/`, `src/staging/seed.ts`, `src/db/rights-check.ts`, `src/http/health.ts`, `docs/betrieb/` (German guides), new tests.
- Changed: `src/config.ts`, `src/http/app.ts`, `src/http/security.ts`, `src/http/render.ts`, `src/views/layout.eta`, `src/public/app.css`, `src/db/rights.ts`, `src/db/roles.ts`, `src/cli/db-roles.ts`, `src/cli/retention.ts`, `src/audit/audit.ts`, `src/i18n/de/*.json`, `package.json` (scripts only), `tsconfig.json` (include `ops/`), `.env.example`, `README.md`.
- Outside components (design section 1): Hetzner Cloud and Object Storage, Docker with Compose, Caddy, Let's Encrypt, `age`, `rclone`, the official `node`, `postgres` and `caddy` images, and GitHub's public API.
- No new npm dependency. No change in `.github/` by agents.

## Needed from the owner

Agents may not do these, and some need a person with a payment method or a password manager. Design section 14 has them as small numbered steps for a beginner, and group 8 turns them into the guide `docs/betrieb/staging-einrichten.md`. Never post a secret in chat, an issue or the repository.

1. Check the prices, data-processing agreements and object lock in design section 1 at the URLs given, and note the date. If staging with backups costs more than €20 a month, stop and say so in the plan's issue.
2. Before group 6 can pass CI: add this line to `.github/actions/setup/action.yml`, in the step "Start the test database", directly before the line `echo "DATABASE_URL=…`:
   ```
               echo "PG_TOOLS_CONTAINER=test-database" >> "$GITHUB_ENV"
   ```
3. Create the Hetzner account, the server, the separate storage project with its bucket, and the subdomain `staging.<your-domain>`.
4. Log in over SSH, install Docker, clone the repository, and run `npm run db:roles` through Compose, putting each printed password straight into its file on the server.
5. Create the `age` key pair on your own computer and keep the private key only in your password manager. Put only the public key on the server.
6. Create the Caddy users, one per person.
7. If group 4 couldn't look up the image digests (no network access), run the command its handoff note gives and paste the digests into `Dockerfile` and `compose.yaml` in a pull request.
8. Agree to two consequences of decisions 7 and 8 (the server can't read the storage and has no private key), or say otherwise before approving:
   a) The weekly staging restore test restores each week's fresh backup **before** it is encrypted (design section 12). Decrypting and downloading are tested by hand (step 9).
   b) `./rollback` can't decrypt the uploaded pre-deploy backup, so `./deploy` also keeps an unencrypted copy on the server (root only, `chmod 600`) until the next deploy or for at most 7 days (design section 13).
9. Every three months, and before production: download the newest backup with your own storage key, decrypt it on your computer with the private key, and follow the recovery guide on a throwaway server or in Docker on your computer.

These stay open for management or the data protection officer. This plan lists them and settles none of them:

1. Data-processing agreements with Hetzner (server and storage) and the check service of stage 5b.
2. How long backups and logs are kept in production. Erased data lives in backups until they expire (here at most 14 days).
3. Who has access to the server, each database credential, the storage keys and the backup private key, and how that access is recorded and withdrawn.
4. Whether a data protection impact assessment is needed. The owner thinks it probably is, because the app records where minors are.
5. Whether IP addresses may be logged anywhere. This plan logs none on purpose.
6. Whether a gap of up to 10 minutes in the erasure list is acceptable for production.
7. Whether the live database must be encrypted at rest in production (see "Left out").
8. The audit log's retention period must stay at least 14 days, or the erasure list loses entries a restore needs (design section 11).
9. The open items of stages 3, 4a and 4b are still open.
