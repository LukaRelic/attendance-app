# Proposal

## Why

Stage 4 of `docs/requirements.md` covers "Administration, history, retention, export and deletion". Stage 4a (archived as `2026-12-21-stage-4a-administration-history`) built administration and history and left everything else to this plan, stage 4b. The privacy section asks for "configurable retention periods, secure deletion and deactivated accounts", "least privilege" and "export of a person's data, to answer access requests". Until now the application's database user owns every table and nothing is ever deleted. The owner settled stage 4b in issue #1 (answers "1a … 12a") and summarised the decisions in issue #67.

## What Changes

- **Database roles.** Four fixed roles replace the single database user. `attendance_owner` (`MIGRATION_DATABASE_URL`) owns the schema and runs migrations. `attendance_app` (`DATABASE_URL`) gets only the rights in the rights matrix (design section 3): no `DELETE` on the seven protected tables, `UPDATE` on `excused_absences` only on the cancel and end columns, no `TRUNCATE`, no DDL. `attendance_retention` (`RETENTION_DATABASE_URL`) may only call three functions. `attendance_purger` can't log in and owns the `SECURITY DEFINER` functions that delete. Triggers allow `DELETE` on protected tables only to `attendance_purger`. A new command `npm run db:roles` creates the roles. Migrations stop when the roles are missing, and the app refuses to start in production when its database user owns a table or may delete from a protected table. **BREAKING** for existing installations: they need the roles, the new variables and a one-time change of table ownership (design, "Migration Plan").
- **Retention periods.** A table `retention_periods`, written only by migrations, holds one period in whole days for each of eight kinds of data, each marked `placeholder` or `approved`. There are no defaults in code. A missing, zero or negative period makes retention refuse, and so does a placeholder unless `RETENTION_ALLOW_PLACEHOLDER=true` (test and staging only). This reverses decision 11a in issue #1, as the stage 4b task asks.
- **The retention job.** `npm run retention` and `npm run retention -- --dry-run`, started by hand. Cut-offs are computed in the database in `Europe/Vienna` from the open check date. One transaction per kind of data, each audited as `retention.purged` with only the kind, cut-off and count. A second run at the same moment exits with an error. A failing kind is rolled back completely and the run stops with a non-zero exit code. Deactivated accounts past their period are erased by the same code as a manual erasure.
- **History inside the periods.** Every page shows only rows inside their kind's period, even before the job has run. The history start date gets a lower limit, and residents' 7-day list shrinks when the reports period is shorter.
- **Correction audit entries.** From now on `attendance.corrected` holds only the resident ID, check date and reason code. Old entries and migrations stay unchanged.
- **Export.** An administrator downloads one JSON file `auskunft-<date>.json` with a person's data, with German field names. It is built in memory, never written to disk, sent with `Cache-Control: no-store` and audited as `account.exported`. It holds no password hash, session or device data, no staff username or ID in a resident's export, and no resident name or ID in a staff export.
- **Erasure.** An administrator erases a deactivated account on a confirmation page by typing its username. The database checks deactivation, the username and the actor's active administrator role under the 4a administrator lock and the retention lock. A resident is deleted with all their data. A staff account becomes a `geloescht-<8 hex>` placeholder whose marks stay. Audit entries stay until the audit period ends. `account.erased` records only the actor and target IDs. Nobody erases themselves or the last administrator.
- New audit actions `retention.purged`, `account.exported` and `account.erased`, and the actor label `cli:retention`.
- **Backups.** Deleted and erased data stays in backups until they expire. Backups belong to stage 5.

### Covered requirements

- Privacy: "Configurable retention periods, secure deletion and deactivated accounts", "Least privilege, with privacy-friendly defaults" and "Export of a person's data, to answer access requests".
- Security: "Role-based access, checked on the server for every protected operation" and "Audit logs for sensitive actions, including access to sensitive information" (exports).
- Open questions: the second half of "May every educator see the full history, and how long is it kept?". The periods themselves stay open (see "Needed from the owner").
- Tests: residents can't reach other residents' records, and educators can't do administrators' work.

### Left out (smallest version)

Left for stage 5:
- Backups, their retention and their deletion. Removing erased data from backups.
- Running the retention job on a schedule. It is started by hand.
- Holding and rotating the database credentials in a secret manager.

Left out altogether:
- A settings page for retention periods. Periods change only through a migration.
- Exports in other formats than JSON, exports requested by residents themselves, and exports of several people at once.
- Partial erasure (only some kinds of data) and an undo for erasure.
- Removing the staff placeholder accounts. They stay as long as marks refer to them.
- Shortening history for administrators and residents beyond what the periods hide. There is no new history view.
- Rewriting old `attendance.corrected` entries or older migrations.
- Showing the expiry date of each row to users.

Nothing in this plan claims that the application fulfils the GDPR. It builds the technical measures above and tests them as listed in `tasks.md`.

## Capabilities

### New Capabilities

- `database-roles`: the four database roles, the rights each one has, the triggers that guard deletion, the role-creation command and the checks at migration and start-up.
- `data-retention`: retention periods, cut-offs, the retention command and hiding expired rows on every page.
- `data-export`: the administrator's export of one person's data as a JSON file.
- `account-erasure`: erasing a deactivated account by hand or when its period has passed.

### Modified Capabilities

- `attendance-history`: history gets a lower limit and shows only marks, corrections and ranges inside their periods.
- `presence-reports`: reports may be deleted by retention and erasure only, and the 7-day list shrinks with the reports period.
- `attendance-check`: the `attendance.corrected` entry holds only the resident ID, check date and reason code, and the latest self-report is shown only inside the reports period.
- `audit-log`: entries may be deleted only by retention after the audit period, and the new actions and actor label.
- `excused-absences`: ranges may be deleted only by retention and erasure.
- `user-accounts`: the account data includes the erasure time, and the account list shows the export and erasure actions and erased accounts.

## Impact

- New migrations `migrations/0007_database_roles.sql` and `migrations/0008_retention_erasure.sql`.
- New modules: `src/db/roles.ts`, `src/db/rights.ts`, `src/cli/db-roles.ts`, `src/cli/retention.ts`, `src/retention/`, `src/export/` and `src/erasure/`, new views and the translation files `src/i18n/de/export.json` and `src/i18n/de/erasure.json`.
- Changed: `src/db/migrate.ts` and `src/cli/migrate.ts` (role checks, `MIGRATION_DATABASE_URL`), `src/server.ts` (start-up check), `src/history/`, `src/presence/`, `src/check/` (periods, correction audit details), `src/accounts/` (list, buttons), `src/audit/audit.ts`, `package.json` (two scripts, no dependency), `.env.example` and `README.md`.
- Tests: `test/helpers/db.ts` creates the roles and connects as `attendance_app`. Existing tests that change the schema or delete rows on purpose run those setup statements through a superuser pool, without changing what they assert. New database, HTTP, CLI and Playwright tests.
- No new dependency. No change in `.github/`.

## Needed from the owner

Agents need nothing in `.github/`: CI's superuser `DATABASE_URL` is enough for the tests to create the roles. No new secret is needed for CI. The application stays on staging with invented data.

These stay open for management or the data protection officer. The plan lists them and doesn't settle them:

1. Each retention period: marks, corrections, self-reports, excused absences, the audit log, deactivated resident accounts, deactivated staff accounts and login traces. Also whether the audit log may outlive the data it refers to. Until then only placeholders exist, and the job refuses to run in production.
2. The legal basis and stated purpose for each kind of data, and for minors, whether parents must be told.
3. Which records must be kept despite an erasure request, and for how long. Under 3a nothing is kept, so keeping anything would need a new decision. Also whether audit entries holding only IDs after an erasure are acceptable.
4. Who may ask for an export or erasure, how identity is checked, and how the file is handed over. In the app, only administrators can export.
5. Whether staff usernames should appear in a resident's export. The plan follows 2a and leaves them out until someone decides otherwise.
6. Whether one administrator is enough for an erasure (4a).
7. How long backups are kept.
8. Who holds the owner, retention and app database credentials in stage 5.
9. The open items from stages 3 and 4a ("Needed from the owner" there) are still open.
