# Design

## Context

See `proposal.md` for why. Stages 1 to 4a run everything as one database user, which owns every table. Append-only tables (`audit_log`, `presence_reports`, `attendance_corrections`) and `excused_absences` are guarded by triggers from migrations 0001, 0004, 0005 and 0006. `attendance_marks`, `residents` and `users` have no delete guard. `src/db/migrate.ts` applies `migrations/*.sql` in order, one transaction each. Each test file gets its own schema through `test/helpers/db.ts`, connected with CI's superuser `DATABASE_URL` and `-c search_path=<schema>`. Test files run in parallel (`--test-concurrency=4`). The 4a administrator lock is `SELECT id FROM users WHERE role = 'administrator' AND deactivated_at IS NULL ORDER BY id FOR UPDATE` (`src/accounts/administration.ts`). Check dates and the 06:00 rule live in `src/check/check-day.ts`. Text comes from `src/i18n/de/<namespace>.json` through `t()`, and a test fails on unused keys.

Six agents build this plan. The sections below fix every name they share. "Group N" refers to `tasks.md`. Issue #1 holds the owner's answers. This plan works from the summary of them in issue #67.

## Goals / Non-Goals

**Goals:**
- The web application's database user can't delete protected data, truncate, or change the schema, and the tests prove it for every protected table.
- Every deletion goes through a few `SECURITY DEFINER` functions whose checks run inside the database.
- Retention, erasure and export are covered by the tests listed in `tasks.md`, including clock changes and simultaneous runs.

**Non-Goals:**
- No scheduler, no backup handling, no secret manager. Those are stage 5.
- No new history view and no change to who may see what. Only the periods limit what is shown.
- No change to old audit entries or old migrations.

## Decisions

### 1. No new dependency

Everything uses `pg`, Fastify, Eta, `node:crypto` and the existing `playwright-core`. Random values in SQL use `gen_random_uuid()`, which PostgreSQL 13+ has without an extension.

### 2. Roles (group 1)

| Role | Login | Used by | Purpose |
|---|---|---|---|
| `attendance_owner` | yes | `npm run migrate` (`MIGRATION_DATABASE_URL`) | Owns the schema and all tables, runs migrations. Member of `attendance_purger`, so it can hand functions to it. |
| `attendance_app` | yes | `npm start`, `create-admin`, `recover-admin` (`DATABASE_URL`) | Rights of the matrix (section 3). |
| `attendance_retention` | yes | `npm run retention` (`RETENTION_DATABASE_URL`) | `USAGE` on the schema and `EXECUTE` on three functions. No table rights. |
| `attendance_purger` | no | nobody directly | Owns the `SECURITY DEFINER` functions (section 5). |

All four are `NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS`.

`src/db/rights.ts` (group 1) holds the shared names:

```ts
export const DATABASE_ROLES = {
  owner: 'attendance_owner',
  app: 'attendance_app',
  retention: 'attendance_retention',
  purger: 'attendance_purger'
} as const;
export type DatabaseRoleNames = { [K in keyof typeof DATABASE_ROLES]: string };

export const PROTECTED_TABLES = [
  'audit_log', 'presence_reports', 'attendance_corrections', 'excused_absences',
  'attendance_marks', 'residents', 'users'
] as const;

export type TableRight = 'SELECT' | 'INSERT' | 'UPDATE' | 'DELETE';
export interface TableRights {
  app: TableRight[];
  /** Columns the app may update when `app` lacks UPDATE on the whole table. */
  appUpdateColumns?: string[];
  purger: TableRight[];
}
/** Every table in the schema, and nothing else. Section 3. */
export const RIGHTS_MATRIX: Record<string, TableRights>;
```

`src/db/roles.ts` (group 1):

```ts
/**
 * Creates the missing roles in one transaction under pg_advisory_xact_lock(4_200_401),
 * so parallel test files don't race. Existing roles are left unchanged.
 * With passwords: true, new login roles get LOGIN and a random password
 * (randomBytes(24).toString('base64url')); otherwise every new role is NOLOGIN.
 * Always runs GRANT <purger> TO <owner>.
 */
export function ensureDatabaseRoles(
  client: PoolClient,
  options: { passwords: boolean; names?: DatabaseRoleNames }
): Promise<{ created: string[]; passwords: Record<string, string> }>;
```

The role statements can't take parameters. Names come only from `DATABASE_ROLES` or the test's generated names and pass through `client.escapeIdentifier`; passwords pass through `client.escapeLiteral`.

`npm run db:roles -- <admin URL>` (`src/cli/db-roles.ts`, script `"db:roles": "node src/cli/db-roles.ts"`):
1. Exactly one argument, a `postgres:`/`postgresql:` URL. Otherwise print the usage and exit 1. Never print the URL, also not in errors (print only the SQLSTATE, as `cli.database_error_code` does).
2. `ensureDatabaseRoles(client, { passwords: true })`.
3. In the same transaction, for the database of the URL: `ALTER SCHEMA public OWNER TO attendance_owner` and `REVOKE CREATE ON SCHEMA public FROM PUBLIC`, so migrations can grant on it.
4. Print one line per created role, with its password once (`cli.db_roles.created`), and one line per existing role (`cli.db_roles.exists`). Exit 0.

### 3. Rights matrix (group 1)

Rights given by `migrations/0007_database_roles.sql`. Everything not listed is not granted. Nobody but the owner has `TRUNCATE`, `REFERENCES` or `TRIGGER`. Identity columns don't need sequence rights.

| Table | `attendance_app` | `attendance_purger` |
|---|---|---|
| `users` | SELECT, INSERT, UPDATE | SELECT, UPDATE, DELETE |
| `residents` | SELECT, INSERT, UPDATE | SELECT, DELETE |
| `rooms` | SELECT, INSERT, UPDATE | — |
| `attendance_marks` | SELECT, INSERT, UPDATE | SELECT, DELETE |
| `attendance_corrections` | SELECT, INSERT | SELECT, DELETE |
| `presence_reports` | SELECT, INSERT | SELECT, DELETE |
| `excused_absences` | SELECT, INSERT, UPDATE (`last_date`, `cancelled_by`, `cancelled_at`, `ended_by`, `ended_at`) | SELECT, DELETE |
| `audit_log` | SELECT, INSERT | SELECT, INSERT, DELETE |
| `sessions` | SELECT, INSERT, UPDATE, DELETE | SELECT, DELETE |
| `login_failures` | SELECT, INSERT, UPDATE, DELETE | SELECT, DELETE |
| `known_devices` | SELECT, INSERT, UPDATE, DELETE | SELECT, DELETE |
| `retention_periods` (0008) | SELECT | SELECT |
| `schema_migrations` | — | — |

`attendance_retention` has no table rights.

Notes:
- `last_date` is in the app's column list because ending a range early (migration 0006) shortens it. The trigger still allows only the cancel/end rule.
- The app needs `UPDATE` on `users`, `residents` and `attendance_marks` for password changes, renames, moves, and corrections. The issue's "`UPDATE` stays refused" applies to the append-only tables, which have no `UPDATE` grant and whose triggers refuse it too. The tests check `UPDATE` refusal on `audit_log`, `presence_reports`, `attendance_corrections` and the other columns of `excused_absences`.
- `SELECT … FOR UPDATE` needs an `UPDATE` right; the app has it everywhere it locks rows (`login_failures`, `excused_absences` through the column grant).

`migrations/0007_database_roles.sql`:

```sql
DO $$
DECLARE s text := quote_ident(current_schema());
BEGIN
  EXECUTE format('REVOKE ALL ON SCHEMA %s FROM PUBLIC', s);
  EXECUTE format('GRANT USAGE ON SCHEMA %s TO attendance_app, attendance_retention, attendance_purger', s);
  EXECUTE format('REVOKE ALL ON ALL TABLES IN SCHEMA %s FROM PUBLIC', s);
END $$;
-- then the GRANT statements of the table above

-- DELETE only for the purger, TRUNCATE for nobody.
CREATE OR REPLACE FUNCTION reject_audit_log_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND current_user = 'attendance_purger' THEN RETURN OLD; END IF;
  RAISE EXCEPTION 'audit_log is append-only';
END;
$$;
-- the same change for reject_presence_report_mutation(),
-- reject_attendance_correction_mutation() and reject_excused_absence_delete(),
-- keeping each one's message.

CREATE FUNCTION reject_protected_delete() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND current_user = 'attendance_purger' THEN RETURN OLD; END IF;
  RAISE EXCEPTION '% is protected', TG_TABLE_NAME;
END;
$$;
-- For attendance_marks, residents and users:
--   CREATE TRIGGER <table>_reject_delete BEFORE DELETE ... FOR EACH ROW
--   CREATE TRIGGER <table>_reject_truncate BEFORE TRUNCATE ... FOR EACH STATEMENT
```

`current_user` inside a trigger fired by a statement in a `SECURITY DEFINER` function is the function's owner, so only the purger's functions pass. The owner itself is refused too, so a mistaken manual `DELETE` fails.

### 4. Migrations, start-up and test set-up (group 1)

`src/db/migrate.ts`:

```ts
export class MissingRolesError extends Error { constructor(readonly missing: string[]) }
export class WrongMigrationUserError extends Error { constructor(readonly expected: string) }
export function migrate(pool: Pool, options?: { roles?: DatabaseRoleNames }): Promise<string[]>;
```

Before creating `schema_migrations`, `migrate` reads `pg_roles` and `current_user`. Missing roles throw `MissingRolesError`. A `current_user` other than the owner throws `WrongMigrationUserError`. `options.roles` exists for tests only.

`src/cli/migrate.ts` reads `MIGRATION_DATABASE_URL` instead of `DATABASE_URL`. For the two errors it prints `cli.migrate.missing_roles` ("Datenbankrollen fehlen: {roles}. Zuerst `npm run db:roles` ausführen.") or `cli.migrate.wrong_user`, and exits 1. Other errors keep the generic message.

`src/db/startup-check.ts`:

```ts
export type PrivilegeProblem = { kind: 'owns_tables' } | { kind: 'can_delete'; table: string };
/** Tables of current_schema() owned by current_user, and DELETE on PROTECTED_TABLES. */
export function checkAppPrivileges(db: Queryable): Promise<PrivilegeProblem[]>;
```

`src/server.ts` calls it before `buildApp` when `config.nodeEnv === 'production'`. Any problem: log one line per problem (table names only), end the pool, `process.exitCode = 1`, don't listen.

`test/helpers/db.ts`:

```ts
export interface TestDatabase {
  /** attendance_app, like the running application. */
  pool: Pool;
  /** CI's superuser on the test schema. Only for setting up what no role may do. */
  superPool: Pool;
  /** attendance_retention. */
  retentionPool: Pool;
  schema: string;
  /** For child processes: app and retention connection strings. */
  connectionString: string;
  retentionConnectionString: string;
  close: () => Promise<void>;
}
/** Runs fn on one superPool client after SET ROLE role, then RESET ROLE. */
export function withRole<T>(superPool: Pool, role: string, fn: (client: PoolClient) => Promise<T>): Promise<T>;
```

`createTestDatabase()`:
1. With the superuser `DATABASE_URL`: `ensureDatabaseRoles(client, { passwords: false })`. The roles are created once in the cluster and reused.
2. `CREATE SCHEMA "<schema>" AUTHORIZATION attendance_owner`.
3. Migrate with a pool whose `options` are `-c search_path=<schema> -c role=attendance_owner`.
4. `pool`: `-c search_path=<schema> -c role=attendance_app`. `retentionPool`: the same with `attendance_retention`. The connection strings carry the same `options`.
5. `close()` drops the schema as superuser.

No test holds a password. `SET ROLE` through `-c role=` works because the session user is a superuser.

Existing tests that set up something the app may not do (creating a failure trigger in `stage2-privacy.test.ts`, deleting a user in `migrate.test.ts`) switch that statement to `superPool` or `withRole(superPool, 'attendance_purger', …)`. Tests that assert a trigger's message run the statement through `withRole(superPool, 'attendance_owner', …)`, so the trigger is still what they test, and a new assertion checks that the app gets a permission error. No assertion is removed.

### 5. Retention periods and functions: `migrations/0008_retention_erasure.sql` (group 2)

```sql
DO $$ BEGIN
  EXECUTE format('GRANT CREATE ON SCHEMA %s TO attendance_purger', quote_ident(current_schema()));
END $$;
-- Pins the search path that SET search_path FROM CURRENT captures.
SELECT set_config('search_path', quote_ident(current_schema()) || ', pg_temp', true);

ALTER TABLE users ADD COLUMN erased_at timestamptz;
ALTER TABLE users ADD CHECK (erased_at IS NULL OR deactivated_at IS NOT NULL);

-- Whole days. No positivity CHECK on purpose: the functions refuse bad values,
-- and the tests set 0 and -5 as the owner to prove it.
CREATE TABLE retention_periods (
  kind text PRIMARY KEY CHECK (kind IN ('marks', 'corrections', 'reports', 'excuses', 'audit',
    'deactivated_residents', 'deactivated_staff', 'login_traces')),
  days integer NOT NULL,
  status text NOT NULL CHECK (status IN ('placeholder', 'approved'))
);
-- Placeholders only, not recommendations. Management decides the real values.
INSERT INTO retention_periods (kind, days, status) VALUES
  ('marks', 365, 'placeholder'), ('corrections', 365, 'placeholder'),
  ('reports', 90, 'placeholder'), ('excuses', 365, 'placeholder'),
  ('audit', 730, 'placeholder'), ('deactivated_residents', 180, 'placeholder'),
  ('deactivated_staff', 180, 'placeholder'), ('login_traces', 30, 'placeholder');
GRANT SELECT ON retention_periods TO attendance_app, attendance_purger;

-- audit_log: add 'retention.purged', 'account.exported', 'account.erased' to the
-- action check, and 'cli:retention' to the actor_label check.
```

A later migration that approves a period runs `UPDATE retention_periods SET days = …, status = 'approved' WHERE kind = …`.

Functions (all `SET search_path FROM CURRENT`, all `REVOKE EXECUTE … FROM PUBLIC`):

| Function | Kind | Owner | `EXECUTE` for |
|---|---|---|---|
| `open_check_date(at timestamptz) RETURNS date` | SQL, `STABLE` | owner | app, purger |
| `retention_cutoffs(at timestamptz) RETURNS TABLE (kind text, days integer, status text, cutoff_date date, cutoff_at timestamptz)` | SQL, `STABLE` | owner | app, purger |
| `retention_period(p_kind text, p_allow_placeholder boolean) RETURNS TABLE (cutoff_date date, cutoff_at timestamptz)` | plpgsql | purger | — |
| `erase_account(p_target uuid, p_actor uuid, p_actor_label text) RETURNS void` | plpgsql | purger | — |
| `retention_count(p_kind text, p_allow_placeholder boolean) RETURNS TABLE (cutoff date, matching bigint)` | plpgsql, `SECURITY DEFINER` | purger | retention |
| `purge_expired(p_kind text, p_allow_placeholder boolean) RETURNS TABLE (cutoff date, purged bigint)` | plpgsql, `SECURITY DEFINER` | purger | retention |
| `erase_expired_accounts(p_kind text, p_allow_placeholder boolean) RETURNS TABLE (cutoff date, purged bigint)` | plpgsql, `SECURITY DEFINER` | purger | retention |
| `erase_person(p_target uuid, p_actor uuid, p_confirm_username text) RETURNS text` | plpgsql, `SECURITY DEFINER` | purger | app |

The migration creates the purger's functions, runs `ALTER FUNCTION … OWNER TO attendance_purger` for each, and finally `REVOKE CREATE ON SCHEMA … FROM attendance_purger`. Later migrations that add such functions grant and revoke `CREATE` the same way.

Cut-offs:

```sql
-- open_check_date: the check date that is open at `at`.
SELECT ((at AT TIME ZONE 'Europe/Vienna') - interval '6 hours')::date;

-- retention_cutoffs: one row per stored period. Bad periods give NULL cut-offs,
-- so comparisons with them are never true and pages show nothing.
SELECT kind, days, status,
  CASE WHEN days > 0 THEN open_check_date(at) - days END AS cutoff_date,
  CASE WHEN days > 0 THEN ((open_check_date(at) - days) + time '06:00') AT TIME ZONE 'Europe/Vienna' END AS cutoff_at
FROM retention_periods;
```

The database computes cut-offs for both the job (with `now()`) and the pages (with the app's injected clock), so there is one formula. 06:00 is never inside a clock change in Vienna, so `cutoff_at` is always well defined.

Kept and deleted, per kind (deleted when the condition is true):

| Kind | Deleted rows |
|---|---|
| `marks` | `attendance_marks.check_date < cutoff_date` |
| `corrections` | `attendance_corrections.check_date < cutoff_date` |
| `reports` | `presence_reports.reported_at < cutoff_at` |
| `excuses` | `excused_absences.last_date < cutoff_date` |
| `audit` | `audit_log.occurred_at < cutoff_at` |
| `login_traces` | `sessions.last_seen_at`, `login_failures.failed_at`, `known_devices.last_used_at` `< cutoff_at`; the count is the sum |
| `deactivated_residents` | resident accounts with `deactivated_at < cutoff_at` and `erased_at IS NULL`, through `erase_account` |
| `deactivated_staff` | educator and administrator accounts likewise |

`retention_period` raises, with these SQLSTATEs, which `src/retention/run.ts` maps to messages:
- `AR001` the row is missing, `AR002` `days <= 0`, `AR003` placeholder and `p_allow_placeholder` is false.

The retention lock key is `hashtextextended('attendance.retention:' || current_schema(), 0)`. Using the schema keeps parallel test schemas apart. Inside the functions `current_schema()` is the pinned schema. The command computes it with the same expression in its own session, whose search path starts with the same schema.

`retention_count`, `purge_expired` and `erase_expired_accounts` start with `pg_try_advisory_xact_lock(<key>)`. It succeeds in the session that already holds the command's session lock, and fails in any other, which raises `AR004`. Then they call `retention_period`. `purge_expired` refuses the two account kinds and `erase_expired_accounts` the others (`AR005`). Both delete, then insert one `retention.purged` entry with `actor_label = 'cli:retention'` and details `{ "kind": …, "cutoff": "YYYY-MM-DD", "count": … }`, and return the cut-off date and the count. `retention_count` only counts.

`erase_expired_accounts` first takes the 4a administrator lock, then `SELECT id FROM users WHERE … ORDER BY id FOR UPDATE`, then calls `erase_account(id, NULL, 'cli:retention')` for each.

`erase_account(p_target, p_actor, p_actor_label)` expects the target locked and checked:
- Resident (a `residents` row with `user_id = p_target`): delete its `attendance_corrections`, `attendance_marks`, `presence_reports` and `excused_absences` rows, the `residents` row, and the `users` row. `sessions` and `known_devices` go with it by `ON DELETE CASCADE`.
- Staff: in a loop until the name is free, `username = 'geloescht-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 8)`; `password_hash = '!erased'` (not an Argon2 string, so `verifyPassword` returns false); `must_change_password = false`; both temporary-password columns NULL; `erased_at = now()`; `updated_at = now()`. Delete its `sessions` and `known_devices`. Marks, corrections and ranges stay.
- Insert `account.erased` with `actor_user_id = p_actor`, `actor_label = p_actor_label`, `target_user_id = p_target`, details `{ "role": … }`.

`erase_person(p_target, p_actor, p_confirm_username)` returns one of `'erased'`, `'own_account'`, `'actor_inactive'`, `'busy'`, `'not_found'`, `'active'`, `'wrong_username'`, `'last_administrator'`, in this order of checks:
1. `p_target = p_actor` → `own_account`.
2. The 4a administrator lock. `p_actor` not in it → `actor_inactive`.
3. `pg_try_advisory_xact_lock(<key>)` false → `busy`.
4. `SELECT … FROM users WHERE id = p_target FOR UPDATE`. No row, or `erased_at` set → `not_found`.
5. `deactivated_at IS NULL` → `active`.
6. `username <> p_confirm_username` → `wrong_username`.
7. Target is an administrator and no other active administrator exists → `last_administrator` (can't happen after steps 2 and 5, checked anyway as in 4a).
8. `erase_account(p_target, p_actor, NULL)` → `erased`.

Locks are always taken in the order: retention lock (command only), administrator rows, target rows. `erase_person` only tries the retention lock, so it can't wait on the command, and no deadlock is possible.

### 6. The retention command (group 3)

`src/retention/run.ts`:

```ts
export const RETENTION_KINDS = ['marks', 'corrections', 'reports', 'excuses',
  'deactivated_residents', 'deactivated_staff', 'login_traces', 'audit'] as const;
export type RetentionKind = (typeof RETENTION_KINDS)[number];
export interface KindResult { kind: RetentionKind; cutoff: string; count: number }
export type RetentionFailure = 'missing_period' | 'invalid_period' | 'placeholder' | 'busy' | 'error';
export type RetentionOutcome =
  | { kind: 'done'; results: KindResult[] }
  | { kind: 'failed'; results: KindResult[]; failedKind: RetentionKind | null; reason: RetentionFailure };
export function runRetention(pool: Pool, options: { dryRun: boolean; allowPlaceholder: boolean }): Promise<RetentionOutcome>;
```

It takes one client, runs `SELECT pg_try_advisory_lock(<key>)` (false → `failed`, `busy`, `failedKind: null`, nothing done), then for each kind in `RETENTION_KINDS` order: `BEGIN`, `SELECT * FROM <function>($1, $2)`, `COMMIT`. Account kinds use `erase_expired_accounts`, the others `purge_expired`, and the dry run uses `retention_count` for all. On an error: `ROLLBACK`, map the SQLSTATE (`AR001` → `missing_period`, `AR002` → `invalid_period`, `AR003` → `placeholder`, `AR004` → `busy`, others → `error`) and stop. Finally `pg_advisory_unlock` and release.

`src/cli/retention.ts` (script `"retention": "node src/cli/retention.ts"`):
- Arguments: none, or exactly `--dry-run`. Anything else: usage, exit 1.
- `RETENTION_DATABASE_URL` is required. `RETENTION_ALLOW_PLACEHOLDER` is `true`, `false` or unset (false). Any other value: error, exit 1. It isn't tied to `NODE_ENV`, because staging also runs with `NODE_ENV=production`.
- Prints one line per kind: kind, cut-off and count (`cli.retention.line`, `cli.retention.dry_run_line`), then a summary. On failure it prints the kind and the reason's message and exits 1. Never prints the URL, a name or a row.

### 7. Pages inside the periods, and correction entries (group 4)

Queries join the cut-offs as a scalar subquery with the request's `now` as a parameter, for example `(SELECT cutoff_date FROM retention_cutoffs($n::timestamptz) WHERE kind = 'corrections')`. A missing row or a bad period gives NULL, so nothing matches.

Signature changes:
- `src/retention/cutoffs.ts` (new): `findCutoffDate(db: Queryable, kind: 'marks' | 'corrections' | 'excuses', now: Date): Promise<CheckDate | null>` (with `to_char(…, 'YYYY-MM-DD')`).
- `src/history/routes.ts`: a date also needs `date >= findCutoffDate(pool, 'marks', instant)`, otherwise 404 with no audit entry; a null cut-off answers 404 for every date. The date field gets `min` set to that cut-off.
- `listCorrections(db, date, now)`: adds `AND attendance_corrections.check_date >= (cut-off of corrections)`.
- `listHistory(db, date, now)`: the excused lateral join adds `AND last_date >= (cut-off of excuses)`.
- `findLatestReport(db, residentId, now)` and `listReportsSince(db, residentId, since, now)`: add `AND reported_at >= (cutoff_at of reports)`. `storeReport` passes `input.now`, so a report past its period also doesn't make a new one "unchanged".
- `listCheckOverview(db, checkDate, now)` and `listRoomMarks(db, checkDate, roomId, now)`: the `latest_report` lateral join adds the same condition. Their routes pass `now()`.
- `applyMark`: the `attendance.corrected` details become exactly `{ residentId, checkDate, reason }`.

The `/me` list keeps its 7-day start; the cut-off is applied on top, so the later of the two wins.

### 8. Export: `src/export/` (group 5)

| Route | Access | Body |
|---|---|---|
| `POST /accounts/:id/export` | `['administrator']` | `_csrf` |

`src/export/build.ts`:

```ts
export interface ExportFile { filename: string; body: string }
/** null for an unknown or erased account. */
export function exportAccount(pool: Pool, input: { targetId: string; actorId: string; now: Date }): Promise<ExportFile | null>;
```

One `REPEATABLE READ` transaction reads everything, inserts `account.exported` (actor, target, empty details) and commits. Only then is the file sent. The body is `JSON.stringify(data, null, 2)`, built in memory. The route sends it with `Content-Type: application/json; charset=utf-8`, `Content-Disposition: attachment; filename="auskunft-<YYYY-MM-DD>.json"` (Vienna date of `now`) and `Cache-Control: no-store`. A non-UUID or `null` gives 404.

The export contains every stored row (spec "Export holds everything still stored"), not only rows inside the periods, because it answers what is held. Times are ISO 8601 in UTC (`toISOString()`), dates `YYYY-MM-DD`. Field names (`src/i18n/de/export.json` holds the German labels used as values):

```jsonc
{
  "format": "auskunft-1",
  "erstellt_am": "2027-03-14T19:05:00.000Z",
  "konto": {
    "benutzername": "lina.beispiel",
    "rolle": "Bewohner/in",            // or "Erzieher/in", "Administrator/in"
    "angelegt_am": "…", "geaendert_am": "…", "deaktiviert_am": "…" // or null
  },
  // Residents only, otherwise null.
  "bewohnerdaten": { "vorname": "Lina", "nachname": "Beispiel", "zimmer": "Ahorn", "angelegt_am": "…" },
  // Residents: their own data. Empty for staff.
  "kontrollen": [{ "datum": "2027-03-13", "status": "anwesend", "quelle": "von Erzieher/in bestätigt", "zeit": "…" }],
  "korrekturen": [{ "datum": "…", "vorher": "abwesend", "nachher": "anwesend", "grund": "später zurückgekommen", "zeit": "…" }],
  "selbstmeldungen": [{ "zeit": "…", "meldung": "außer Haus", "quelle": "selbst gemeldet" }],
  "entschuldigte_abwesenheiten": [{ "von": "…", "bis": "…", "eingetragen_am": "…", "storniert_am": null, "beendet_am": null }],
  // Staff: their own actions, without residents. Empty for residents.
  "eigene_kontrollen": [{ "datum": "…", "status": "anwesend", "zeit": "…" }],
  "eigene_korrekturen": [{ "datum": "…", "vorher": "…", "nachher": "…", "grund": "…", "zeit": "…" }],
  "eigene_abwesenheitseintraege": [{ "von": "…", "bis": "…", "aktion": "eingetragen", "zeit": "…" }], // "storniert", "beendet"
  // Both: audit entries where the person is actor ("selbst") or only target ("betroffen").
  "protokoll": [{ "aktion": "login.succeeded", "zeit": "…", "rolle": "selbst" }]
}
```

- `eigene_kontrollen` lists the marks whose `marked_by` is the person. `eigene_abwesenheitseintraege` lists ranges they created (`eingetragen`, `created_at`), cancelled (`storniert`) or ended (`beendet`).
- No hash, temporary-password state, session, CSRF token, known device, staff username or ID in a resident's export, and no resident name, username or ID in a staff export. Audit details and other account IDs are never copied.
- The account list gets an "Auskunft (JSON)" button on every row that isn't erased, including the administrator's own.

### 9. Erasure: `src/erasure/` (group 5)

| Route | Access | Behaviour |
|---|---|---|
| `GET /accounts/:id/erase` | `['administrator']` | Confirmation page `erase.eta` |
| `POST /accounts/:id/erase` | `['administrator']` | Body `username` (string, maxLength 64), `_csrf` |

- Non-UUID, unknown or erased target: 404. Own account: `recordRefusal` with `access.denied` (as in 4a) and 403. Active target: 409 page.
- The page shows the username, the role, "deaktiviert seit …", a warning that erasure can't be undone and that backups keep data until they expire, the export button and a form with an empty `username` field and the button "Endgültig löschen".
- `POST` trims the typed username and calls `SELECT erase_person($1, $2, $3) AS result` with the target, the logged-in administrator and the typed name. `erased` → 303 to `/accounts`. `wrong_username` → page again with 400 and an error. `active`, `last_administrator`, `busy` → 409 page with its own message. `not_found` → 404. `own_account`, `actor_inactive` → 403.
- The account list shows erased accounts (`erased_at` set) as "gelöscht" with no buttons, and gives deactivated accounts that aren't erased a link "Löschen …" to the page. `Account` and `listAccounts` gain `erasedAt: Date | null`.
- Text goes in `src/i18n/de/erasure.json` and `src/i18n/de/export.json`.

### 10. Tests

- Invented names only, for example `anna.verwaltung`, `erik.betreuer`, `lina.beispiel`, `max.muster` and the rooms "Ahorn" and "Birke".
- Database tests that depend on the job's `now()` read the cut-off with `retention_cutoffs(now())` first, place rows one second before and exactly at it, run the job, and read `open_check_date(now())` again; if it changed (a 06:00 Vienna boundary passed in between), the test repeats once.
- The clock-change tests call `retention_cutoffs(at)` and `open_check_date(at)` with fixed instants: 03:59:59 and 04:00:00 UTC on 28 March 2027, and 04:59:59 and 05:00:00 UTC on 31 October 2027, and periods that put the cut-off date on those days. They also compare `open_check_date(at)` with `openCheckDate(at)` from `check-day.ts`.
- Partial failure: as superuser, a test adds a trigger on `presence_reports` that raises after the first deleted row, runs the job, and checks that the reports and their audit entry are untouched, the earlier kinds are done and the later ones untouched.
- Simultaneous runs: `Promise.all` of two `runRetention` calls on two pools, plus a test that holds the lock in another session.
- `test/http/stage4b-access.test.ts` lists the three new routes with `allowed: 'administrator'` and fails when a route ending in `/export` or `/erase` is missing from its table.

## Risks / Trade-offs

Security and privacy risks, how each is handled and where it is tested:

- [The app deletes or rewrites protected data, through a bug or an attacker] → No `DELETE` or `TRUNCATE` grant, no ownership, and triggers that refuse deletes by anyone but the purger. Tested per table and statement (group 1).
- [The app is set up with the owner's credentials by mistake] → Refuses to start in production when it owns a table or may delete from a protected table. Tested with the owner role (group 1).
- [Search-path hijacking of `SECURITY DEFINER` functions] → `SET search_path FROM CURRENT` captured as `<schema>, pg_temp`, `EXECUTE` revoked from `PUBLIC`, and the purger may no longer create objects after the migration. Tested with a decoy `presence_reports` table first in the caller's path (group 2).
- [A compromised app erases anyone by passing another administrator's ID to `erase_person`] → The function still needs a deactivated, non-erased target with the right username and an active administrator as actor. Accepted: the app is trusted to pass the logged-in user, as for every other action. Tested that educators, deactivated administrators and wrong usernames are refused (groups 2 and 5).
- [The retention credentials are misused] → They can only call three functions that use stored periods and the database clock, and accept no cut-off. Placeholders are refused unless the flag is set. Tested by direct table access being refused and by placeholders without the flag (groups 1 and 2).
- [Retention deletes too much at a time boundary or on a clock-change night] → One SQL formula, tested at 06:00 and on both clock-change nights, and with rows on both sides of each cut-off (group 2).
- [A failing kind leaves half-deleted data] → One transaction per kind, rolled back on error. Tested with a forced failure (group 3).
- [Two runs, or a run and an erasure, interfere] → Session advisory lock for the run, a transaction lock check in every function, the 4a administrator lock for erasures. Tested (groups 2, 3 and 5).
- [Reactivation and erasure at the same moment] → Both take the administrator lock first. Tested with `Promise.all` (group 5).
- [Erasing the wrong person] → Only deactivated accounts, typed username, export button on the same page, administrator only. Tested (group 5).
- [An export leaks another person's data or a secret] → Built by queries filtered on the target, with no staff identity for residents and no resident identity for staff, and no audit details. Tested by seeding two residents and two educators and searching the file for every other name, username, ID, hash and token (groups 5 and 6).
- [An export lingers on the server or in a cache] → Built in memory, `no-store`, never logged. Tested by headers and captured logs (group 5).
- [The test set-up hides a production gap: tests use `SET ROLE` from a superuser, so a test could `RESET ROLE`] → Production uses separate login roles. A test asserts `current_user` and `session_user` of the app pool so the difference stays visible. The start-up check is the production guard.
- [`CREATE ROLE … PASSWORD` may appear in the server log if statement logging is on] → README tells the operator to check `log_statement` before running `db:roles`. The command prints each password only once and never the admin URL.
- [Audit entries keep IDs of erased people] → They hold only IDs, until the audit period ends. Whether that is acceptable is item 3 in "Needed from the owner".
- [Erased data stays in backups] → Said on the erasure page and in the README. Backups belong to stage 5.
- [Pages and the job disagree about what is expired] → Both use `retention_cutoffs`. Tested by history hiding expired rows before the job (group 4).
- [The export shows rows that pages hide] → Deliberate: an access request needs everything held. Spec "Export holds everything still stored".
- [Corrections longer than marks can't be seen in history for dates before the marks cut-off] → Accepted for the smallest version; the export still shows them.
- [Staff placeholders stay forever] → Accepted. They hold no personal data and keep marks consistent.

## Migration Plan

1. As a database administrator, check that statement logging won't record passwords, then run `npm run db:roles -- <admin URL>` once and store the three printed passwords.
2. An installation from before this stage has tables owned by its old user. The administrator runs `REASSIGN OWNED BY <old user> TO attendance_owner` once (README). New installations skip this.
3. Set `MIGRATION_DATABASE_URL`, `DATABASE_URL` and `RETENTION_DATABASE_URL` (`.env.example`), run `npm run migrate`, then start the app. 0007 and 0008 apply once.
4. Retention refuses in production until a migration approves the periods. Staging may run it with `RETENTION_ALLOW_PLACEHOLDER=true`.

Rollback means restoring the backup taken before the migration, as in earlier stages, and pointing `DATABASE_URL` back to the old user. Staging only, invented data.

## Open Questions

None that change the specs, the approach or the task breakdown. The items in the proposal's "Needed from the owner" are for management or the data protection officer.
