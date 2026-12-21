# Tasks

Each group is one issue and one pull request. Read `proposal.md`, `design.md` and `specs/` first. Section numbers below refer to `design.md`. No group adds a dependency, and there is no project setup. Use invented names only. No group changes `.github/`.

## 1. Database roles, rights and test set-up

Agent: claude
Depends on: none

- [ ] 1.1 Add `src/db/rights.ts` and `src/db/roles.ts` with `ensureDatabaseRoles` (design sections 2 and 3); verify by a database test with generated role names that it creates four roles that aren't superusers and can't create roles or databases, that the purger can't log in, that with `passwords: true` the three login roles get one password each, that a second call creates nothing and returns no password, and that the generated roles are dropped afterwards
- [ ] 1.2 Add `src/cli/db-roles.ts` and the `db:roles` script (section 2); verify by CLI tests against a temporary database created and dropped by the test that the command makes `attendance_owner` the owner of its `public` schema, reports existing roles without printing a password, and that a missing or invalid argument exits 1 without printing the argument
- [ ] 1.3 Add the role and user checks to `migrate` and `MIGRATION_DATABASE_URL` to `src/cli/migrate.ts` (section 4); verify by database tests that missing role names stop `migrate` before `schema_migrations` exists with `MissingRolesError` naming them, that a superuser without `SET ROLE` gets `WrongMigrationUserError`, and by a CLI test that the message names the role and `npm run db:roles` and the exit code is 1
- [ ] 1.4 Rewrite `test/helpers/db.ts` as in section 4 and move the existing setup statements the app role may not run to `superPool` or `withRole`, without removing or weakening any assertion; verify that `pool` reports `current_user` `attendance_app`, that two test files creating their roles at the same moment both pass, and that `npm run check` passes
- [ ] 1.5 Add `migrations/0007_database_roles.sql` (section 3); verify by a rights test that compares every table of the schema with `RIGHTS_MATRIX` for `attendance_app`, `attendance_retention` and `attendance_purger` (table and column rights), and fails for a table missing from the matrix, which the test proves by creating an extra table as the owner
- [ ] 1.6 Verify by database tests that `attendance_app` gets an error and leaves the rows unchanged for `DELETE`, `TRUNCATE` and `ALTER TABLE … DISABLE TRIGGER ALL` on each of the seven protected tables, for `UPDATE` on `audit_log`, `presence_reports`, `attendance_corrections` and on `first_date` of `excused_absences`, and for `CREATE TABLE`; that `attendance_retention` gets a permission error for `SELECT`, `INSERT`, `UPDATE` and `DELETE` on every table; and that `attendance_owner` deleting from each protected table is refused by the trigger while the purger role succeeds
- [ ] 1.7 Add `src/db/startup-check.ts` and call it from `src/server.ts` in production (section 4); verify by database tests that the owner role gets `owns_tables`, a role granted `DELETE` on `residents` gets `can_delete` for it, and `attendance_app` gets none, and by a test that starts `src/server.ts` with `NODE_ENV=production` as the owner role and sees exit code 1 and no connection URL in the output
- [ ] 1.8 Add `MIGRATION_DATABASE_URL` and `RETENTION_DATABASE_URL` to `.env.example`, and a README section on the four roles, `npm run db:roles`, `REASSIGN OWNED` for older installations, checking `log_statement` first, and running the tests locally with a superuser `DATABASE_URL`; verify that `npm run check` passes

## 2. Retention periods and database functions

Agent: claude
Depends on: 1

- [ ] 2.1 Add the first part of `migrations/0008_retention_erasure.sql`: `users.erased_at`, `retention_periods` with the eight placeholders, the new audit actions and actor label, `open_check_date` and `retention_cutoffs` (design section 5), add the three actions and the label to `src/audit/audit.ts`, and `retention_periods` to `RIGHTS_MATRIX`; verify by database tests that the eight rows are placeholders, that `attendance_app` can read but not change them, and that `recordAudit` accepts the new actions and `cli:retention`
- [ ] 2.2 Verify the cut-offs by database tests: `open_check_date` at 03:59:59 and 04:00:00 UTC on 28 March 2027 and at 04:59:59 and 05:00:00 UTC on 31 October 2027 matches `openCheckDate` from `check-day.ts`, `retention_cutoffs` gives a `cutoff_at` of 04:00 UTC for a cut-off date of 28 March 2027 and 05:00 UTC for 31 October 2027, a 30-day period during the check for 14 March 2027 gives 12 February, and a period of 0 or -5 gives NULL cut-offs
- [ ] 2.3 Add `retention_period`, `retention_count`, `purge_expired` and `erase_expired_accounts` owned by `attendance_purger` with the grants of section 5; verify by database tests through `retentionPool` that each kind deletes exactly the rows before its cut-off and keeps those at and after it (check dates for marks, corrections and ranges; 05:59:59 and 06:00:00 for reports, audit entries, login traces and deactivations), that each call writes one `retention.purged` entry with only kind, cut-off and count, that `retention_count` changes nothing, and that a missing, zero, negative or (without the flag) placeholder period raises `AR001`, `AR002` or `AR003` with nothing changed
- [ ] 2.4 Add `erase_account` and `erase_person` (section 5); verify by database tests that erasing a resident deletes their account, record, marks, corrections, reports, ranges, sessions and devices and nothing of another resident; that erasing an educator leaves a `geloescht-` placeholder with `erased_at`, no sessions or devices and their marks intact, which fails `verifyPassword`; that audit entries are unchanged and `account.erased` holds only the actor, target and role; and that an active target, a wrong username, the actor's own account, an educator or deactivated administrator as actor, and an erased target each return their code with nothing changed
- [ ] 2.5 Verify the locks and the search path by database tests: `erase_person` returns `busy` and the functions raise `AR004` while another session holds the retention lock; `erase_expired_accounts` skips an account reactivated before the call; and a function called after the caller created its own `presence_reports` table in another schema placed first in `search_path` works on the application's table and leaves the decoy untouched; run `npm run check`

## 3. The retention command

Agent: copilot
Depends on: 2

- [ ] 3.1 Add `src/retention/run.ts` with `runRetention` (design section 6); verify by database tests with `allowPlaceholder: true` that a run with expired rows of every kind deletes exactly those, returns one result per kind in the fixed order and writes eight `retention.purged` entries, and that a dry run returns the same counts and changes no row and no audit entry
- [ ] 3.2 Verify the failure rules by database tests: a trigger added as superuser that raises after the first deleted report makes the run return `failed` for `reports` with every report and no `retention.purged` entry for reports left, the earlier kinds done and the later kinds untouched; a missing, zero, negative or placeholder period without the option fails at that kind with the matching reason; and two runs started with `Promise.all` give one `done` and one `busy`, as does a run while another session holds the lock
- [ ] 3.3 Add `src/cli/retention.ts`, the `retention` script and the texts in `cli.json` (section 6); verify by CLI tests with `retentionConnectionString` that `--dry-run` prints a line per kind and exits 0, that an unknown argument or `RETENTION_ALLOW_PLACEHOLDER=yes` exits 1, that placeholders without the variable exit 1 with the placeholder message and nothing deleted, and that no output contains the connection URL or a seeded name
- [ ] 3.4 Add `RETENTION_ALLOW_PLACEHOLDER=false` to `.env.example` and a README section on `npm run retention`, the dry run, placeholders (test and staging only), and that deleted data stays in backups until they expire, which belongs to stage 5; run `npm run check`

## 4. Pages inside the periods and correction entries

Agent: copilot
Depends on: 2

- [ ] 4.1 Add `src/retention/cutoffs.ts` and the date limit in `src/history/routes.ts` (design section 7); verify by HTTP tests with a fixed clock and periods set as the owner, without running the job, that a date before the marks cut-off answers 404 and writes no `history.viewed`, that the cut-off date itself is shown, that a missing marks period makes every date 404, and that the date field has `min`
- [ ] 4.2 Filter corrections and ranges in `listCorrections` and `listHistory` (section 7); verify by database and HTTP tests that a correction before the corrections cut-off and a range ending before the ranges cut-off are hidden while the rows still exist, and that those inside their periods are still shown
- [ ] 4.3 Filter reports in `findLatestReport`, `listReportsSince`, `storeReport`, `listCheckOverview` and `listRoomMarks` (section 7); verify by HTTP tests that with a 3-day reports period `/me` at 20:00 on 15 March shows the 06:00 report of 12 March and not the 05:59 one, that a resident whose only report is past its period sees "Noch keine Meldung" and can store the same state again, that the room page and overview no longer show such a report, and that a missing reports period shows no report
- [ ] 4.4 Reduce the `attendance.corrected` details to `residentId`, `checkDate` and `reason` (section 7); verify by database and HTTP tests that a new correction's entry has exactly those three keys and no state or previous educator, that an entry written before with states is unchanged, and that `attendance_corrections` still stores both states; run `npm run check`

## 5. Export and erasure

Agent: claude
Depends on: 2, 3

- [ ] 5.1 Add `src/export/` with `exportAccount` and `POST /accounts/:id/export` (design section 8); verify by HTTP tests that a resident's export holds their account, record, marks with "von Erzieher/in bestätigt", corrections, reports with "selbst gemeldet", ranges and audit entries as "selbst" or "betroffen", including a report past its period that the job hasn't deleted, and that the response has the attachment name `auskunft-<date>.json`, a JSON content type and `Cache-Control: no-store`
- [ ] 5.2 Verify the export's privacy by HTTP tests with two residents in one room and two educators: a resident's file contains no other resident's name, username or ID, no educator username or ID, no hash, session token, CSRF token or device data; an educator's file lists their marks, corrections and range actions and contains no resident name, username or ID; every export writes one `account.exported` entry; a failed audit write sends no file; unknown, malformed and erased IDs get 404; and no captured log line contains the file's content
- [ ] 5.3 Add `src/erasure/`, `erase.eta`, `erasure.json` and the two routes (section 9); verify by HTTP tests that an administrator erases a deactivated resident with the typed username and is sent to `/accounts`, that a wrong username gets 400 with nothing erased, that an active account gets 409 on both routes, that the own account gets 403 with `access.denied` recorded, that an unknown or erased account gets 404, and that a retention lock held by another session gets 409 with nothing erased
- [ ] 5.4 Verify by a database test that an administrator reactivating and another erasing the same deactivated account with `Promise.all` leave either an active, unerased account or an erased one with the reactivation answering `not_found`, never both
- [ ] 5.5 Update the account list (sections 8 and 9); verify by HTTP tests that active and deactivated accounts and the own account have the export button, that deactivated ones have the erasure link, and that an erased educator shows "gelöscht" with no buttons
- [ ] 5.6 Add a README section on export and erasure: who may use them, every field name of the file and what it means, that erased staff become `geloescht-…` placeholders, that audit entries stay until the audit period ends, and that backups keep data until they expire; run `npm run check`

## 6. Access, privacy and browser checks across stage 4b

Agent: claude
Depends on: 4, 5

- [ ] 6.1 Add `test/http/stage4b-access.test.ts` (design section 10); verify it asserts for every new route that residents and educators get 403 with nothing changed, no file sent and `access.denied` recorded, that requests without a session get 303 to `/login` or 401, that administrators get through, and that it fails when a route ending in `/export` or `/erase` is missing from its table
- [ ] 6.2 Extend the privacy tests; verify that after an export, an erasure and a retention run, no captured log line, error page, command output or audit entry contains a seeded name, room name, username of an erased account, password, hash or session token, and that the new audit entries hold only IDs, the role, the kind, the cut-off and a count
- [ ] 6.3 Add one Playwright test in `test/e2e/` with the existing `playwright-core` helpers at 1024 × 768: an administrator opens a deactivated resident's erasure page, downloads the export and finds the resident's username in it and no other resident's, types the username, erases the resident, and sees the account gone from the list, all without horizontal scrolling
- [ ] 6.4 Run `npm run check` and fix anything stage 4b broke; verify it passes, and record in the handoff note that the proposal's "Needed from the owner" items 1–9 are still open

## Workflow follow-up

- Management or the data protection officer decide items 1–9 of the proposal's "Needed from the owner" before any real data is used. Until the periods are approved by a migration, retention refuses to run in production.
- Archive the change after all groups are merged and the owner has tried the result.
