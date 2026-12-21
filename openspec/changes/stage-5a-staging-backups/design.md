# Design

## Context

See `proposal.md` for why. Today the app runs only in tests and on developers' machines. `src/config.ts` reads `DATABASE_URL`, `PORT`, `HOST` (default `127.0.0.1`), `NODE_ENV` (default `production`), `PUBLIC_ORIGIN`, `COOKIE_SECURE` and `TRUST_PROXY` (`false` or 1–5). In production `src/server.ts` refuses to start when its database user owns a table or may delete from a protected table. Stage 4b created four roles (`src/db/rights.ts`, `src/db/roles.ts`, `npm run db:roles -- <admin URL>`), the rights matrix and its test, `erase_account(p_target, p_actor, p_actor_label)` (owned by `attendance_purger`, expects a locked target; a staff erasure sets `erased_at`, and a check constraint needs `deactivated_at` then), the retention lock key `hashtextextended('attendance.retention:' || current_schema(), 0)` and `runRetention`. `RETENTION_ALLOW_PLACEHOLDER` is read only by `src/cli/retention.ts`. Fastify logs one line per request with method, route and status only. CI starts `postgres:17` as container `test-database` with superuser `app` and `DATABASE_URL=postgres://app:app@127.0.0.1:5432/app_test`.

Eight agents build this plan ("group N" refers to `tasks.md`). The sections below fix the names, files and formats they share. Stage 5b builds on the file layout in section 8 and the job status files in section 10.

## Goals / Non-Goals

**Goals:**
- A staging server that a beginner can set up from a German guide, within €20 a month.
- Nothing on staging can be mistaken for production, and nothing production-only is weakened by staging.
- A backup that can be lost, stolen or restored without bringing back erased data for longer than 14 days.

**Non-Goals:**
- Monitoring, warnings, the retention timer, log rotation, automatic updates (5b).
- Production. No step in this plan may run with `DEPLOYMENT=production` on a server.

## Decisions

### 1. Hosting and outside components

**Comparison.** No agent could fetch the providers' pages on 2026-12-21. Every figure below is an estimate from memory and is marked **nicht geprüft**. Owner step 1 (section 14) checks them at the URLs given and writes the date next to each.

| | Hetzner Cloud (recommended) | Scaleway | Clever Cloud |
|---|---|---|---|
| What runs where | One VM (2 vCPU, 4 GB) with Docker Compose: app, PostgreSQL 17, Caddy. Backups to Hetzner Object Storage | Managed PostgreSQL + Serverless Containers + Object Storage | Node.js app + managed PostgreSQL add-on + Cellar object storage |
| Monthly cost incl. backup storage | about €5 server incl. IPv4 + about €6 object storage base price = about €11 (**nicht geprüft**) | about €12–15 smallest managed PostgreSQL + €0–10 containers + under €1 storage = about €15–25 (**nicht geprüft**) | about €15–20 smallest app + about €10–20 smallest PostgreSQL + storage = about €25–40 (**nicht geprüft**) |
| Effort for a beginner | Highest: own server, SSH, Docker, updates (5b). The guide covers every step | Medium: no server to maintain, but several consoles and container settings | Lowest for the app (git push), but a paid add-on per service and less control over PostgreSQL |
| Backups | Ours (this plan): encrypted, off-site, object lock | Provider's automatic backups (same provider, location choosable) plus ours if wanted | Provider's daily backups of the add-on plus ours if wanted |
| Data-processing agreement | Offered in the Hetzner console (**nicht geprüft**) | Offered as part of the terms (**nicht geprüft**) | Offered (**nicht geprüft**) |
| Location | Germany (Falkenstein, Nuremberg) or Finland (Helsinki); storage in another of these | France, Netherlands, Poland | France |
| Object lock | Offered for Object Storage (**nicht geprüft**) | Offered (**nicht geprüft**) | Not known (**nicht geprüft**) |

Sources to check (all **nicht geprüft**, 2026-12-21):
- Hetzner Cloud prices: https://www.hetzner.com/cloud/
- Hetzner Object Storage prices and features: https://www.hetzner.com/storage/object-storage/ and https://docs.hetzner.com/storage/object-storage/
- Hetzner data-processing agreement: https://docs.hetzner.com/general/general-terms-and-conditions/data-privacy-faq/
- Scaleway prices: https://www.scaleway.com/en/pricing/ ; managed databases: https://www.scaleway.com/en/database/ ; serverless containers: https://www.scaleway.com/en/serverless-containers/ ; contracts and DPA: https://www.scaleway.com/en/contracts/
- Clever Cloud prices: https://www.clever-cloud.com/pricing/ ; legal and DPA: https://www.clever-cloud.com/legal/

Hetzner stays the choice (decision 1a). If the checked total exceeds €20, the owner stops and says so in the plan's issue.

**Outside components and why:**

| Component | Why |
|---|---|
| Hetzner Cloud server (Germany or Finland) | EU hosting within budget; decision 1a |
| Hetzner Object Storage, separate project and location | Backups survive the loss of the server or its project; object lock; decision 7a |
| Docker Engine with Compose plugin (from Docker's apt repository) | Runs the three services and one-off jobs the same way everywhere; decision 1a |
| Official images `node:24-bookworm-slim`, `postgres:17`, `caddy:2`, pinned by digest | Maintained bases; digests make builds repeatable. Dependabot updates them in 5b |
| Caddy | HTTPS with automatic certificates, redirect, forwarded-address handling and `basic_auth` in a few lines; decisions 1a and 4a |
| Let's Encrypt (through Caddy) | Free, automatic certificates |
| `age` (Debian package in the backup image) | Simple public-key file encryption; the server needs only the public key; decision 8a |
| `rclone` (Debian package in the backup image) | Uploads to S3-compatible storage from a stream, with checksums, without an npm dependency |
| GitHub's public REST API, unauthenticated | `./deploy` checks branch and CI without a token or deploy key |

Each component is named in the guide with this reason.

### 2. `DEPLOYMENT` (group 1)

`src/config.ts`:

```ts
export type Deployment = 'staging' | 'production';
/** Unset means production. Anything else throws Error('DEPLOYMENT must be staging or production'). */
export function readDeployment(env: NodeJS.ProcessEnv): Deployment;
export interface Config { /* … as today … */ deployment: Deployment; }
```

`loadConfig` sets `deployment: readDeployment(env)`. Commands that don't load the full config (`retention`, `seed:staging`, `restore:finish`) call `readDeployment` directly.

- **Banner.** `render()` passes `staging: boolean` to every view; `layout.eta` shows, as the first element of `<body>`, `<p class="staging-banner" role="note"><%= it.t('common.staging_banner') %></p>` when it is true. Text "Testsystem, nur erfundene Daten" in `src/i18n/de/common.json`. Style in `app.css`: full width, high-contrast, no layout shift on the check pages (the e2e layout checks still pass). How `render()` learns the setting: `buildApp` decorates the Fastify instance with `deployment`, and `render(reply, …)` reads `reply.server.deployment`.
- **`noindex`.** `installSecurity` adds `X-Robots-Tag: noindex, nofollow` to every response when `config.deployment === 'staging'`.
- **`robots.txt`.** Registered only on staging: `GET /robots.txt`, `access: 'public'`, `text/plain; charset=utf-8`, body `User-agent: *\nDisallow: /\n`. In production the route doesn't exist (404 as for any unknown path).
- **Retention.** `src/cli/retention.ts`: after the existing checks, `RETENTION_ALLOW_PLACEHOLDER=true` with `readDeployment(env) !== 'staging'` prints `cli.retention.placeholder_only_staging` ("Platzhalter-Fristen sind nur auf dem Testsystem erlaubt (DEPLOYMENT=staging).") and exits 1 before connecting. Existing CLI tests that set the flag add `DEPLOYMENT: 'staging'`; no assertion changes.
- `.env.example`: `DEPLOYMENT=` with the comment `# staging or production; unset means production`.

### 3. `/healthz` (group 1)

`src/http/health.ts`, registered in `buildApp` whenever a pool is given:

```ts
app.get('/healthz', { config: { access: 'public' }, logLevel: 'silent' }, handler);
```

- The handler runs `SELECT 1` on the pool with a 2-second limit (`Promise.race` with a timer that is cleared afterwards; the query's client is released either way). Success: `200`, `text/plain; charset=utf-8`, body `ok`. Error or time-out: `503`, empty body.
- `Cache-Control: no-store` on both. No audit entry. `logLevel: 'silent'` suppresses Fastify's request lines for this route; the handler logs nothing.
- The access-control hook treats it like other public routes. It doesn't load a session (no cookie is read or set) — group 1 checks this in `installAccessControl` and skips session loading for `/healthz` if needed.

### 4. Roles: backup, rotation, administrator connection (group 2)

`src/db/rights.ts` gains `backup: 'attendance_backup'` in `DATABASE_ROLES`. `ROLE_ORDER` becomes owner, app, retention, backup, purger.

`ensureDatabaseRoles` (same lock, same transaction):
- Creates `attendance_backup` like the other login roles.
- Always runs `GRANT pg_read_all_data TO attendance_backup` (idempotent, like the purger grant). Before creating anything it checks `pg_has_role(current_user, 'pg_read_all_data', 'USAGE WITH ADMIN OPTION')` or `rolsuper`; if neither, it raises a dedicated error, `MissingGrantRightError`, so nothing is created. `src/cli/db-roles.ts` prints `cli.db_roles.missing_grant_right` ("Der Datenbank-Administrator darf pg_read_all_data nicht weitergeben. Als Superuser ausführen oder ADMIN OPTION darauf erteilen.") and exits 1.
- The existing non-superuser CLI test adds, in its superuser set-up, `GRANT pg_read_all_data TO <admin> WITH ADMIN OPTION`, and a new test without that grant expects the refusal.

`src/cli/db-roles.ts`:

```
npm run db:roles -- [<admin URL>]
npm run db:roles -- --rotate <role> [<admin URL>]
```

- The admin URL is the argument if given, otherwise `ADMIN_DATABASE_URL`. Neither, both, or a non-PostgreSQL URL: usage, exit 1. The URL is never printed.
- `--rotate <role>`: `<role>` must be one of `attendance_owner`, `attendance_app`, `attendance_retention`, `attendance_backup` and must exist; otherwise `cli.db_roles.rotate_refused`, exit 1, nothing changed. Then `ALTER ROLE <role> PASSWORD <random>` (`randomBytes(24).toString('base64url')`, escaped as today) and print `cli.db_roles.rotated` with the role and the password once.
- `.env.example`: `ADMIN_DATABASE_URL=` with `# database administrator, only for npm run db:roles; keep it on the server only`, and `BACKUP_DATABASE_URL=` with `# attendance_backup, used by the backup jobs`.

Rights matrix: `TableRights` is unchanged. A new constant `BACKUP_TABLE_RIGHTS = ['SELECT'] as const` documents that `attendance_backup` has `SELECT` (through `pg_read_all_data`) and nothing else on every table. The 4b rights test gains the backup role: for every table, `has_table_privilege` gives `SELECT` true and `INSERT`, `UPDATE`, `DELETE`, `TRUNCATE`, `REFERENCES`, `TRIGGER` false, and `has_function_privilege(…, 'EXECUTE')` is false for every function of the schema.

### 5. Migration `0009_restore_erasure.sql` (group 2)

```sql
ALTER TABLE audit_log DROP CONSTRAINT audit_log_actor_label_check;
ALTER TABLE audit_log ADD CONSTRAINT audit_log_actor_label_check
  CHECK (actor_label IN ('cli:create-admin', 'cli:recover-admin', 'cli:retention', 'cli:restore'));

-- Granted and revoked around the function, as in 0008.
DO $$ BEGIN
  EXECUTE format('GRANT CREATE ON SCHEMA %s TO attendance_purger', quote_ident(current_schema()));
END $$;
SELECT set_config('search_path', quote_ident(current_schema()) || ', pg_temp', true);

CREATE FUNCTION reerase_accounts(p_targets uuid[]) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path FROM CURRENT AS $$ … $$;
ALTER FUNCTION reerase_accounts(uuid[]) OWNER TO attendance_purger;
REVOKE EXECUTE ON FUNCTION reerase_accounts(uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION reerase_accounts(uuid[]) TO attendance_retention;
-- then REVOKE CREATE … FROM attendance_purger
```

`reerase_accounts(p_targets)`:
1. `pg_try_advisory_xact_lock(<retention key>)`; false raises `AR004` (as the other functions).
2. The 4a administrator lock (`SELECT id FROM users WHERE role = 'administrator' AND deactivated_at IS NULL ORDER BY id FOR UPDATE`).
3. For each distinct ID in `p_targets`, ordered: `SELECT … FROM users WHERE id = $1 FOR UPDATE`. No row, or `erased_at` set: skip. Otherwise `UPDATE users SET deactivated_at = coalesce(deactivated_at, now()), updated_at = now()` (the check constraint needs it for staff), then `erase_account(id, NULL, 'cli:restore')`.
4. Returns the number erased.

It may erase the last administrator, because the erasure really happened. The recovery guide says to create a new administrator with `npm run create-admin` then. `src/audit/audit.ts` adds `'cli:restore'` to the actor label type. `RIGHTS_MATRIX` is unchanged (no new table).

### 6. `restore:finish`, the rights check and shared SQL (group 2)

`src/db/rights-check.ts`:

```ts
export interface RightsDifference { table: string; role: string; right: string; expected: boolean; actual: boolean }
/** Compares every table of `schema` with RIGHTS_MATRIX and BACKUP_TABLE_RIGHTS for app, retention, purger and backup,
 *  including column UPDATE rights and tables missing from the matrix (role '*', right 'listed'). */
export function findRightsDifferences(db: Queryable, schema: string): Promise<RightsDifference[]>;
```

It uses only catalog functions (`has_table_privilege`, `has_column_privilege`, `pg_tables`), which `attendance_retention` may call. The 4b rights test switches to it where that keeps every assertion (it may keep its own queries).

`src/restore/finish.ts`:

```ts
export type FinishOutcome =
  | { kind: 'done'; reerased: number; retention: KindResult[] }
  | { kind: 'invalid_list'; line: number }
  | { kind: 'busy' }
  | { kind: 'retention_failed'; outcome: RetentionOutcome }
  | { kind: 'rights_differ'; differences: RightsDifference[] };
export function parseErasureList(text: string): { ids: string[] } | { invalidLine: number };
export function finishRestore(pool: Pool, input: { listText: string; allowPlaceholder: boolean; schema: string }): Promise<FinishOutcome>;
```

Order: parse (every non-empty line must match the UUID pattern; blank lines and a trailing newline are allowed) → `SELECT reerase_accounts($1::uuid[])` in one transaction → `runRetention(pool, { dryRun: false, allowPlaceholder })` → `findRightsDifferences`. Stops at the first failure.

`src/cli/restore-finish.ts`, script `"restore:finish": "node src/cli/restore-finish.ts"`:
- Exactly one argument, a file path. Reads the file (at most 1 MB). Needs `RETENTION_DATABASE_URL`. Placeholder rules exactly as `npm run retention` (section 2). The schema is `current_schema()` of the connection.
- Prints the number re-erased, the retention lines as `npm run retention` does, and `cli.restore_finish.rights_ok` or one line per difference (table, role, right). Never prints a list line, the URL or a name. Exit 0 only for `done`.

Shared SQL used by the backup image (section 10) and by tests, both in group 2 so tests can run them:
- `ops/backup/manifest.sql`: one statement returning one JSON text, as `attendance_backup`:
  ```json
  {"format":"attendance-backup-1","created_at":"2027-01-14T01:30:02Z","migration":"0009_restore_erasure.sql",
   "tables":{"attendance_corrections":3,"attendance_marks":120,…}}
  ```
  Tables of `current_schema()` from `pg_tables`, ordered by name, counted with `query_to_xml(format('SELECT count(*) AS c FROM %I.%I', …))`. `migration` is the highest `schema_migrations` name (group 2 checks the column name). The backup script adds `dump_sha256` and `verified`.
- `ops/backup/erasure-list.sql`: `SELECT DISTINCT target_user_id FROM audit_log WHERE action = 'account.erased' AND occurred_at >= now() - interval '14 days' AND target_user_id IS NOT NULL ORDER BY 1`, output one UUID per line.

### 7. Seed command (group 3)

`src/staging/seed.ts` and `src/cli/seed-staging.ts`, script `"seed:staging": "node src/cli/seed-staging.ts"`, with `DATABASE_URL` (`attendance_app`):

1. `readDeployment(process.env) !== 'staging'` → `cli.seed.only_staging`, exit 1, no connection.
2. In one transaction: `SELECT pg_advisory_xact_lock(4_200_402)` (so two seeds can't both see an empty table; the app role has no `LOCK TABLE` right on `users`), then `SELECT EXISTS (SELECT 1 FROM users)`; true → `cli.seed.not_empty`, exit 1. Everything below runs in the same transaction.
3. Creates with the existing repository functions (so hashes and checks are as usual): rooms "Ahorn", "Birke", "Linde" (positions 1–3); six residents, two per room, with invented names (`Lina Beispiel`, `Timo Muster`, `Zoë Erfundner`, `Aris Probestein`, `Mila Ausgedacht`, `Jonas Erdacht`) and usernames from the existing username rule; educators `erik.betreuer` and `paula.betreuerin`; administrator `anna.verwaltung`. Every account gets a temporary password from `createAccount` and must change it.
4. Marks for the three most recent closed check dates (from `check-day.ts`), every resident present except one absent per date, marked by `erik.betreuer`, inserted through the same code path the check uses if it accepts a past date, otherwise by `INSERT` as `attendance_app` (allowed by the matrix).
5. After commit, prints one line per account: role, username, temporary password (`cli.seed.account`), then `cli.seed.done`. Nothing else, and no password in the audit log.

### 8. Packaging, Compose and Caddy (group 4)

**Repository layout** (5b adds to `ops/`):

```
Dockerfile               app image
.dockerignore            everything except package*.json, src/, migrations/
compose.yaml
deploy                   bash, executable (group 7)
rollback                 bash, executable (group 7)
ops/compose              wrapper: docker compose --project-directory /opt/attendance/app \
                           --env-file /etc/attendance/compose.env -f /opt/attendance/app/compose.yaml "$@"
ops/compose.env.example  non-secret settings (below)
ops/caddy/Caddyfile
ops/proxy-check.ts       staging check of section 8 "Forwarded address" (group 4)
ops/check-commit.ts      GitHub check for ./deploy (group 7)
ops/backup/Dockerfile, backup.sh, erasure-list.sh, restore-test.sh, manifest.sql, erasure-list.sql
ops/run-job              records job status (group 5)
ops/systemd/*.service, *.timer (group 5)
docs/betrieb/            German guides (group 8)
```

**On the server:**

```
/opt/attendance/app/            git clone of the public repository (no key needed)
/etc/attendance/                root:root 700
  compose.env                   0644  non-secret: DEPLOYMENT, SITE_ADDRESS, PUBLIC_ORIGIN, APP_COMMIT
  app.env                       0600  DATABASE_URL (attendance_app)
  migrate.env                   0600  MIGRATION_DATABASE_URL (attendance_owner)
  retention.env                 0600  RETENTION_DATABASE_URL (attendance_retention)
  backup.env                    0600  BACKUP_DATABASE_URL, BACKUP_S3_* (section 10)
  admin.env                     0600  ADMIN_DATABASE_URL (postgres superuser)
  postgres.env                  0600  POSTGRES_PASSWORD
  caddy-users.caddy             0600  one "name bcrypt-hash" line per person
  age-recipient.txt             0644  the public age key
/var/lib/attendance/            root:root 700
  status/                       job status (section 10)
  predeploy/                    unencrypted pre-deploy dump (section 13)
  deploy/                       current and previous commit
```

**`Dockerfile`** (two stages): `FROM node:24-bookworm-slim@sha256:<digest> AS deps` → `COPY package.json package-lock.json ./` → `RUN npm ci --omit=dev` → final `FROM` the same digest → `COPY --from=deps /app/node_modules` and `COPY src/ migrations/ package.json` → `USER 10001:10001` (created with `useradd --system`) → `ENV NODE_ENV=production` → `CMD ["node", "src/server.ts"]`. The group looks up the digest with `docker buildx imagetools inspect node:24-bookworm-slim`; if it can't reach the registry, it says so in the handoff (owner step 7).

**`compose.yaml`** (Compose spec, no `version:`):

| Service | Image | Networks | Secrets file | Notes |
|---|---|---|---|---|
| `postgres` | `postgres:17@sha256:…` | `internal` | `postgres.env` | volume `pgdata`; `command: postgres -c log_error_verbosity=terse -c log_statement=none -c log_min_error_statement=panic`; `POSTGRES_DB=attendance`; healthcheck `pg_isready` |
| `app` | `attendance-app:${APP_COMMIT}`, `build: .` | `internal`, `web` | `app.env` | `read_only: true`, `tmpfs: /tmp`, `HOST=0.0.0.0`, `PORT=3000`, `NODE_ENV=production`, `COOKIE_SECURE=true`, `TRUST_PROXY=1`, `DEPLOYMENT`, `PUBLIC_ORIGIN` from `compose.env`; healthcheck with `node -e` fetching `/healthz` |
| `caddy` | `caddy:2@sha256:…` | `web` | — | `ports: ["80:80", "443:443"]`; mounts `ops/caddy/Caddyfile` and `/etc/attendance/caddy-users.caddy` read-only; volumes `caddy_data`, `caddy_config`; `SITE_ADDRESS` |
| `migrate` | app image | `internal` | `migrate.env` | profile `tools`; `command: ["node", "src/cli/migrate.ts"]` |
| `retention` | app image | `internal` | `retention.env` | profile `tools`; `RETENTION_ALLOW_PLACEHOLDER`, `DEPLOYMENT` from `compose.env` |
| `restore-finish` | app image | `internal` | `retention.env` | profile `tools`; mounts `/var/lib/attendance/restore` read-only |
| `seed` | app image | `internal` | `app.env` | profile `tools` |
| `db-admin` | app image | `internal` | `admin.env` | profile `tools`; for `db:roles` |
| `backup`, `erasure-list`, `restore-test` | `attendance-backup:${APP_COMMIT}`, `build: ops/backup` | `internal`, `egress` | `backup.env` | profile `tools`; added by group 5 |

- `internal`: `internal: true` (no outside access). `web`: Caddy and the app; Caddy needs outside access for Let's Encrypt. `egress`: for the backup jobs' uploads.
- Secrets reach a service only through `env_file: /etc/attendance/<file>`. The Compose CLI (run as root through `sudo ops/compose`) reads them; they are not in the Compose file, the image or the repository. `docker inspect` shows them to root only.
- One-off services run with `ops/compose run --rm <service>`, so their output (passwords from `db:roles`, the seed) disappears with the container's log.
- Group 4 adds `TRUST_PROXY=1` and `HOST=0.0.0.0` only in `compose.yaml`; `.env.example` keeps its local defaults.

**`ops/caddy/Caddyfile`:**

```
{
	email {$ACME_EMAIL}        # optional; for Let's Encrypt expiry notices
}
{$SITE_ADDRESS} {
	@protected not path /healthz
	basic_auth @protected {
		import /etc/caddy/users.caddy
	}
	reverse_proxy app:3000 {
		header_up X-Forwarded-For {remote_host}
		header_up -Authorization
	}
}
```

No `log` directive, so no access log. HTTPS and the HTTP redirect are Caddy's defaults for a domain name. `header_up X-Forwarded-For {remote_host}` replaces any incoming value. `ACME_EMAIL` may stay empty; it isn't personal data of residents but is the owner's address, so it lives only in `compose.env` on the server.

**Forwarded address check (`ops/proxy-check.ts`).** Runs on any computer with Node 24 (or `docker run --rm node:24-bookworm-slim@… node`): asks for the staging URL and one Caddy name and password (from the terminal, not echoed, never printed), then does the login handshake (GET `/login`, cookie, CSRF token) and sends 100 failed logins for invented usernames `pruefung-<n>`, each with a different forged `X-Forwarded-For` from `198.51.100.0/24`, then one more with a new username and forged address. It passes when the last answer is 429. It prints only counts and status codes. The guide runs it once after set-up and notes that the server's own address is then locked out of logins for 15 minutes.

**Packaging tests (`test/unit/packaging.test.ts`):** text checks, no YAML library: every `FROM` has `@sha256:`; a `USER` with a non-zero ID; `npm ci --omit=dev`; `COPY` sources are only `package.json`, `package-lock.json`, `src/`, `migrations/` (and `--from=deps`); `.dockerignore` excludes everything else; in `compose.yaml` only the `caddy` block has `ports:`; the `postgres` block has the three `-c` settings and only the `internal` network; `app` has `read_only: true`; no line has a value matching `postgres(ql)?://`, `PASSWORD=`, `SECRET` or `KEY=` other than variable names; every `env_file` points under `/etc/attendance/`. The Caddyfile check: no `log`, `basic_auth` with `not path /healthz`, `header_up X-Forwarded-For {remote_host}`, `header_up -Authorization`.

### 9. Secrets (group 4 writes this into the guide)

| Secret | Created by | Stored in | Replaced by |
|---|---|---|---|
| `postgres` superuser password | Owner on the server: `openssl rand -base64 32` written straight into `postgres.env` and `admin.env` (as a URL) with the guide's command, never shown | `/etc/attendance/postgres.env`, `admin.env` | `ops/compose exec postgres psql -U postgres -c '\password postgres'` (prompts), then edit both files |
| `attendance_owner`, `attendance_app`, `attendance_retention`, `attendance_backup` passwords | `sudo ops/compose run --rm db-admin npm run db:roles`, printed once | Each copied at once into its file as a URL (`migrate.env`, `app.env`, `retention.env`, `backup.env`); not in the password manager, as they can be rotated | `… db:roles -- --rotate <role>`, edit the file, restart the service using it |
| Server's storage key (write) | Owner in the Hetzner console of the storage project | `backup.env` only | New key in the console, edit `backup.env`, delete the old key |
| Owner's storage key (read, for restores) | Owner in the same console | Password manager only | Same |
| `age` private key | Owner with `age-keygen` on their own computer | Password manager only | New pair; new public key in `age-recipient.txt`; keep the old private key until the last backup encrypted with it has expired (14 days) |
| `age` public key | Same command | `/etc/attendance/age-recipient.txt` | As above |
| Caddy password hashes | `ops/compose run --rm caddy caddy hash-password` (prompts twice, not echoed) | `caddy-users.caddy` | Edit the line, `ops/compose exec caddy caddy reload --config /etc/caddy/Caddyfile` |
| GitHub | None: the public API is used without a token | — | — |

The person's Caddy password is chosen by them and typed only into the prompt. The guide never asks to paste a secret anywhere else.

### 10. Backups (group 5)

**Image `ops/backup/Dockerfile`:** `FROM postgres:17@sha256:<digest>` (the same digest as the `postgres` service), `apt-get install --no-install-recommends age rclone ca-certificates`, copy the scripts and SQL, `USER postgres`, read-only root with `tmpfs: /tmp` in Compose.

**`backup.env`:**

```
BACKUP_DATABASE_URL=postgres://attendance_backup:…@postgres:5432/attendance
BACKUP_S3_ENDPOINT=https://<location>.your-objectstorage.com
BACKUP_S3_REGION=<location>
BACKUP_S3_BUCKET=<bucket>
BACKUP_S3_ACCESS_KEY_ID=…
BACKUP_S3_SECRET_ACCESS_KEY=…
```

These names go into `.env.example` (group 5) without values. The public key is mounted from `age-recipient.txt`. `rclone` is configured only through `RCLONE_CONFIG_S3_*` environment variables set inside the script from these, never on a command line.

**`backup.sh <kind>`** (`kind` = `daily` or `predeploy`), `set -euo pipefail`, never `set -x`:
1. Open one `psql` session as a coprocess: `BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY; SELECT pg_export_snapshot();`.
2. `pg_dump -Fc --snapshot=<id> "$BACKUP_DATABASE_URL" | age -R /run/age-recipient.txt | tee >(sha256sum …) | rclone rcat s3:$BUCKET/backups/<UTC time>-<kind>.dump.age`.
3. In the same session: run `manifest.sql`, then `COMMIT`.
4. Add `dump_sha256` and `"verified": false`, upload as `backups/<same name>.manifest.json` (not encrypted: it holds only table names, counts, a migration name, a time and a checksum).
5. `predeploy` only: also write the unencrypted dump to `/var/lib/attendance/predeploy/<UTC time>.dump` (mounted only for this run) with `umask 077`, and delete older files there (section 13).
6. Never prints a URL, key or row. Error messages name the step only.

**Storage set-up (guide, owner step 3):** bucket in a location other than the server's, in a separate Hetzner project, created with object lock enabled; default retention **compliance mode, 13 days**; lifecycle rule **expire after 13 days** for `backups/` and `erasures/`. Lifecycle runs about once a day, so an object exists at most 14 days. At any time there are 13 or 14 daily backups, plus pre-deploy and weekly ones. This keeps the issue's limit "at most 14 days" rather than exactly 14 daily copies.

The server's key can't be limited to writing on every S3 service. If Hetzner allows a bucket policy or a key that may only `PutObject`, the guide uses it; owner step 1 checks this. Either way, compliance-mode object lock stops the server's key from deleting or overwriting a backup until it expires, and backups are useless without the offline private key.

**`ops/run-job <name> <command…>`** (used by every timer of 5a and 5b): runs the command, then writes `/var/lib/attendance/status/<name>` with one line `<unix seconds> <exit code>` (atomically: write a temp file, `mv`), and on exit code 0 also `/var/lib/attendance/status/<name>.last-success` with `<unix seconds>`. Exits with the command's code. Names: `backup`, `erasure-list`, `restore-test` (5a), `retention` (5b).

**Timers (`ops/systemd/`):**

| Unit | `OnCalendar` | Runs |
|---|---|---|
| `attendance-backup.timer` | `*-*-* 02:30:00 Europe/Vienna`, `Persistent=true` | `ops/run-job backup ops/compose run --rm backup daily` |
| `attendance-erasure-list.timer` | `*:0/10` | `ops/run-job erasure-list ops/compose run --rm erasure-list` |
| `attendance-restore-test.timer` | `Sun *-*-* 03:30:00 Europe/Vienna`, `Persistent=true` | `ops/run-job restore-test ops/compose run --rm restore-test` |

### 11. Erasure list (group 5)

`erasure-list.sh [--local]`: with `--local`, prints the list to stdout and uploads nothing (used by `./rollback`). Otherwise it runs `erasure-list.sql` as `attendance_backup`, encrypts the output with `age` and uploads `erasures/<UTC time>.txt.age`, every run (even when unchanged), so the newest list is never older than 10 minutes and old ones expire with the lifecycle rule. A list covers 14 days of erasures, which is the age of the oldest backup, so restoring any backup with the newest list re-applies every erasure since. This relies on the audit log keeping `account.erased` entries for at least 14 days (open item 8).

### 12. Weekly restore test on staging (group 5)

Decisions 7 and 8 leave the server without a key that can read the storage and without the private key, so it can't download or decrypt a stored backup. The weekly test therefore checks the newest backup at the moment it is made:

`restore-test.sh`: like `backup.sh weekly` up to the snapshot and manifest, but `pg_dump` writes to `/tmp/restore-test/dump` (tmpfs, `umask 077`). Then, inside the same container: `initdb` a throwaway cluster in `/tmp/restore-test/cluster`, start it on a Unix socket only, create the five roles (`NOLOGIN`, plain SQL, names from section 4), `pg_restore --exit-on-error --no-password` into a new database, run `manifest.sql` there, and compare `migration` and `tables` with the dump's manifest. On a match: encrypt and upload the dump as `backups/<time>-weekly.dump.age` with `"verified": true`. Always stop the cluster and delete `/tmp/restore-test` at the end (trap). A mismatch names the table and both counts.

Downloading and decrypting are tested by the owner by hand (owner step 9) and in CI only for the `pg_dump`/`pg_restore` part (section 15).

Rejected: putting a second private key on the server to restore stored backups. It would let anyone who takes over the server decrypt two weeks of backups, including erased data, which decision 8 exists to prevent.

### 13. `./deploy` and `./rollback` (group 7)

Both are bash, `set -euo pipefail`, run with `sudo` from `/opt/attendance/app`, take `flock /var/lib/attendance/deploy/lock`, print `Schritt N: …` before each step and `Fehlgeschlagen bei Schritt N: … — ./rollback stellt den vorigen Stand wieder her.` on failure.

`./deploy <commit>`:
1. `compose.env` has `DEPLOYMENT=staging`, else stop ("Dieses Skript deployt nur das Testsystem.").
2. `git fetch origin main`; resolve `<commit>` to a full SHA.
3. `ops/check-commit.ts <sha>` in the pinned node image (`docker run --rm -v "$PWD/ops:/ops:ro" node:24-bookworm-slim@… node /ops/check-commit.ts`). It calls `GET https://api.github.com/repos/<owner>/<repo>/compare/main...<sha>` and accepts `status` `identical` or `behind`; then `GET …/commits/<sha>/check-runs?check_name=check` and accepts only when the newest run has `conclusion: success`. The repository comes from `git remote get-url origin`. `GITHUB_API_URL` may override the base for tests. Exit codes: 0 ok, 2 not on main, 3 CI failed or pending, 4 API error.
4. `ops/run-job predeploy-backup ops/compose run --rm -v /var/lib/attendance/predeploy:/predeploy backup predeploy`.
5. `git checkout --detach <sha>`; `APP_COMMIT=<sha>` written to `compose.env`; `ops/compose build app backup`.
6. `ops/compose run --rm migrate`.
7. `ops/compose up -d postgres app caddy`.
8. Up to 60 seconds: `curl -fsS https://$SITE_ADDRESS/healthz` must print `ok`.
9. Write `deploy/previous` (old `current`) and `deploy/current` (`<sha>`). Remove `attendance-app` images other than these two.

`./rollback`:
1. Needs `deploy/previous` and a file in `predeploy/`, else stop.
2. `ops/compose stop app`.
3. Erasures since the pre-deploy dump: `ops/compose run --rm erasure-list --local > /var/lib/attendance/restore/erasures.txt` (the same SQL, printed instead of uploaded).
4. As the `postgres` superuser in the `postgres` container: `dropdb attendance`, `createdb attendance`, `ops/compose run --rm db-admin npm run db:roles` (roles exist; hands over `public`), `pg_restore --exit-on-error --dbname attendance` from the pre-deploy dump (streamed with `docker exec -i`).
5. `git checkout --detach <previous>`; `APP_COMMIT=<previous>`.
6. `ops/compose run --rm restore-finish /restore/erasures.txt` (the service mounts `/var/lib/attendance/restore` at `/restore`, read-only).
7. `ops/compose up -d app`; check `/healthz`; swap `current` and `previous`; delete the pre-deploy dump and `erasures.txt`.

Data entered between the deploy and the rollback is lost; the guide says so and recommends rolling back only right after a failed deploy. The unencrypted pre-deploy dump is deleted by the next deploy, by a successful rollback, or by the daily backup job when it is older than 7 days.

**Tests:** `test/unit/check-commit.test.ts` runs `ops/check-commit.ts` against a local HTTP server that imitates the two API answers (identical, behind, ahead, diverged; success, failure, pending, missing; HTTP 403 rate limit) and checks the exit codes. `test/unit/ops-scripts.test.ts` runs `bash -n` on `deploy`, `rollback`, `ops/run-job`, `ops/compose` and `ops/backup/*.sh`, checks that each starts with `set -euo pipefail`, contains no `set -x`, and never echoes a variable whose name contains `URL`, `PASSWORD`, `SECRET` or `KEY`. `ops/run-job` is run with a fake command to check both status files.

### 14. Needed from the owner, as steps (group 8 writes them out in German)

1. Check section 1's prices, agreements and object lock at the URLs, with the date. Stop if over €20.
2. Add the `PG_TOOLS_CONTAINER` line to `.github/actions/setup/action.yml` (exact line in the proposal).
3. Create the Hetzner account and pay. Create project "staging" with one server (Ubuntu 24.04, smallest shared type with at least 4 GB, location Germany or Finland, your SSH key) and project "backup" with one bucket (other location, object lock on, retention and lifecycle as in section 10) and two keys (server write key, your read key).
4. Point `staging.<your-domain>` (A and AAAA records) to the server.
5. First SSH login; create a user with `sudo`, disable password logins; install Docker from Docker's repository; `git clone` to `/opt/attendance/app`; create `/etc/attendance` and `/var/lib/attendance` with the modes of section 8; write `compose.env`.
6. Generate the `postgres` password into its files with the guide's command; start `postgres`; run `db:roles`; put each printed password straight into its file; run the migrations.
7. On your own computer: install `age`, run `age-keygen`, keep the private key line only in the password manager, copy the public key line into `/etc/attendance/age-recipient.txt`.
8. Put the storage endpoint, bucket and server key into `backup.env`.
9. Create the Caddy users; start everything; run `ops/proxy-check.ts`; run the seed; install and enable the timers.
10. Every three months and before production: a restore drill with your read key and private key (`docs/betrieb/wiederherstellung.md`).

### 15. Restore test in CI (group 6)

`test/helpers/pg-tools.ts`:

```ts
/** Runs pg_dump or pg_restore: in PG_TOOLS_CONTAINER with `docker exec -i`, else from PATH.
 *  Throws Error('pg_dump/pg_restore not found: set PG_TOOLS_CONTAINER or install PostgreSQL 17 client tools')
 *  when neither works, and an error naming the version when the tools are older than 17. */
export function runPgTool(tool: 'pg_dump' | 'pg_restore', args: string[], input?: Buffer): Promise<Buffer>;
```

The connection URL passed to the tool is the test superuser URL with another database name; inside the CI container `127.0.0.1:5432` is the same server. Errors from the tool are shown with every `postgres://…@` replaced by `postgres://***@`.

`test/db/restore.test.ts`:
1. `createTestDatabase()`; seed two residents in two rooms with marks, reports, a correction and a range, an educator and an administrator.
2. `pg_dump -Fc --schema=<schema>` → buffer; `manifest.sql` on the schema → expected counts.
3. Deactivate and erase one resident with `erase_person`.
4. `erasure-list.sql` → list text.
5. `CREATE DATABASE r_<hex>` as superuser; `pg_restore --exit-on-error --dbname <new db>` from the buffer.
6. `finishRestore` with a retention-role pool on the new database (`-c search_path=<schema> -c role=attendance_retention`), `allowPlaceholder: true` but periods long enough that retention deletes nothing else.
7. Expect: counts equal the dump's minus the erased resident's rows; no row with that resident's ID; one `account.erased` with `cli:restore`; `findRightsDifferences` empty; every table owned by `attendance_owner`.
8. Drop the new database in `t.after`.

## Risks / Trade-offs

Security and privacy risks, how each is handled and where it is tested:

- [Staging mistaken for production, or production features switched on in staging by accident] → `DEPLOYMENT` unset means production; only `staging` enables banner, `noindex`, seed and placeholders; `./deploy` refuses unless `DEPLOYMENT=staging`. Tested with `DEPLOYMENT` unset for each (group 1, 3) and by the deploy script test (group 7).
- [Search engines index staging] → Access barrier, `X-Robots-Tag`, `robots.txt`. Tested (group 1).
- [A secret leaks through the image, repository, Compose file or logs] → Files under `/etc/attendance/` only, `env_file`, `run --rm` for commands that print passwords, PostgreSQL `log_statement = none` and `log_min_error_statement = panic`, scripts never echo secrets. Tested by the packaging and script tests (groups 4, 5, 7).
- [The database is reachable from the internet] → No published port, `internal` network. Tested by the packaging test; checked on staging with `ss -tlnp` in the guide.
- [Forged `X-Forwarded-For` defeats the login rate limit] → Caddy replaces it, `TRUST_PROXY=1`. App behaviour tested since stage 1; the proxy tested on staging with `ops/proxy-check.ts` (group 4).
- [The access barrier's passwords are weak or shared] → One entry per person, bcrypt, removable singly. The guide asks for a password-manager-generated password. Not tested automatically.
- [`/healthz` leaks information or fills logs] → Only `ok`/503, no logging. Tested (group 1).
- [The backup role is misused to change data] → `pg_read_all_data` only, no function rights. Tested on every table and function (group 2).
- [The backup role can read everything] → Needed for a full dump. Its password is only in `backup.env`; it can't log in from outside (database not published).
- [A stolen storage key deletes or replaces backups] → Separate project, compliance-mode object lock. Checked by the owner in step 3 (try a delete with the server key; the guide shows how).
- [A stolen backup is read] → `age` encryption; the private key isn't on the server. The manifest holds no personal data.
- [Erased data comes back with a restore] → Erasure list and `restore:finish` before the app starts. Tested in CI (group 6) and by unit tests of `reerase_accounts` (group 2).
- [Erasures in the last 10 minutes are lost] → Stated in the guide; open item 6. The guide shows how to compare with the audit log of a surviving database.
- [Erased data lives on in backups] → At most 14 days (lock and lifecycle 13 days plus one lifecycle run). Stated on the erasure page already (4b) and in the guide.
- [Unencrypted pre-deploy dump on the server] → Root-only directory, deleted within 7 days at the latest. The live database on the same disk holds the same data. Owner item 8b.
- [The weekly restore test doesn't test decryption or download] → Owner's quarterly drill; CI tests restore and re-erasure. Owner item 8a.
- [Re-erasure removes the last administrator] → The guide says to run `npm run create-admin` then. Tested that the function erases an active administrator and the command still exits 0 (group 2).
- [`./deploy` trusts GitHub's API answer] → It only gates which commit is deployed; the code comes from the server's own `git fetch` of the same SHA. A spoofed answer would need a TLS compromise. Unauthenticated rate limit (60 per hour) is enough.
- [Caddy logs client IP addresses in error messages, e.g. failed TLS handshakes] → No access log. Whether Caddy's error log contains addresses is checked and handled in 5b (log check).
- [Unencrypted disk] → Listed as an open item and for the production checklist (5b).

## Migration Plan

1. Groups 1–3 change the app and database; groups 4–8 add files around it. CI covers them as usual.
2. The owner follows `docs/betrieb/staging-einrichten.md` once (owner steps 1–9), then deploys with `./deploy <commit>`.
3. Existing local installations: `npm run db:roles` again creates `attendance_backup` and leaves the others; `npm run migrate` applies 0009. Running retention with placeholders now also needs `DEPLOYMENT=staging`.
4. Rollback of this stage on staging: `./rollback` after a failed deploy; for the whole set-up, delete the server and the storage project (invented data only).

## Open Questions

None that change the specs, the approach or the task breakdown. The proposal's owner items 8a and 8b record two choices the owner may reverse before approving.
