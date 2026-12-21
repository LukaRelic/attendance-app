# Attendance app

A web application that replaces paper attendance lists in a residential facility for students. The current version provides a project foundation and placeholder page.

## Setup

Use Node.js 24 or later and install the locked dependencies:

```sh
npm ci
```

Start PostgreSQL 17 in Docker for local development and tests:

```sh
export POSTGRES_USER=attendance
export POSTGRES_PASSWORD=attendance-dev
docker run --name attendance-postgres \
  -e POSTGRES_USER \
  -e POSTGRES_PASSWORD \
  -e POSTGRES_DB=attendance \
  -p 127.0.0.1:5432:5432 \
  -d postgres:17
```

Run all checks with the superuser of that container as `DATABASE_URL`. The tests need a superuser: they create the four database roles below once (without login or password) if they are missing, give each test file its own schema owned by `attendance_owner`, and switch to `attendance_app` or another role with `SET ROLE`. Each test file drops its schema afterwards.

```sh
export DATABASE_URL="postgres://${POSTGRES_USER}:${POSTGRES_PASSWORD}@localhost:5432/attendance"
npm run check
```

To run the app locally, create the roles and use their URLs as described in "Database roles":

```sh
npm run db:roles -- "postgres://${POSTGRES_USER}:${POSTGRES_PASSWORD}@localhost:5432/attendance"
export MIGRATION_DATABASE_URL="postgres://attendance_owner:<password>@localhost:5432/attendance"
npm run migrate
export DATABASE_URL="postgres://attendance_app:<password>@localhost:5432/attendance"
export NODE_ENV=development
npm start
```

Set `DATABASE_URL` back to the superuser before running the tests again.

## Database roles

The application uses four PostgreSQL roles with fixed names. None of them is a superuser or may create roles or databases.

| Role | Login | Used by | Rights |
|---|---|---|---|
| `attendance_owner` | yes | `npm run migrate` (`MIGRATION_DATABASE_URL`) | Owns the schema and all tables, runs migrations. |
| `attendance_app` | yes | `npm start`, `create-admin`, `recover-admin` (`DATABASE_URL`) | Only the table rights in `src/db/rights.ts`: no `DELETE` on protected tables, no `TRUNCATE`, no schema changes. |
| `attendance_retention` | yes | the retention command (`RETENTION_DATABASE_URL`) | No table rights. |
| `attendance_purger` | no | nobody directly | Owns the database functions that delete. Triggers allow `DELETE` on the protected tables only to this role. |

Before creating the roles, check that the server doesn't log the statements, because `CREATE ROLE … PASSWORD` would end up in the log. As a database administrator, run `SHOW log_statement;` and `SHOW log_min_duration_statement;`. `log_statement` must be `none` (`ddl`, `mod` and `all` log `CREATE ROLE`), and `log_min_duration_statement` must be `-1`. Change them first if needed.

Then create the roles once with a database administrator's connection URL. On a hosted database this doesn't have to be a superuser: a user that owns the database and has `CREATEROLE` is enough.

```sh
npm run db:roles -- <admin connection URL>
```

The command creates the missing roles, prints the password of each new login role once, and reports roles that already exist without changing them. It also makes `attendance_owner` the owner of the database's `public` schema and removes the right of all users to create objects in it. It never prints the URL. Store the three passwords in the server's secret store and set `MIGRATION_DATABASE_URL`, `DATABASE_URL` and `RETENTION_DATABASE_URL` (see `.env.example`).

`npm run migrate` stops before changing anything when a role is missing or when it doesn't run as `attendance_owner`. In production (`NODE_ENV=production`), the app refuses to start when its database user owns a table or may delete from a protected table.

## Retention

Set `RETENTION_DATABASE_URL` to the `attendance_retention` connection and run the retention command by hand:

```sh
npm run retention
```

Preview the counts without changing any data or writing audit entries:

```sh
npm run retention -- --dry-run
```

If a run stops at one kind of data, the kinds listed in its output are already deleted and the rest is unchanged.

Retention periods are placeholders until explicitly approved. `RETENTION_ALLOW_PLACEHOLDER=true` lets the command use them and is for tests and staging with invented data only; leave it unset or `false` otherwise. Deleted data may still exist in backups until those backups expire. Backup retention and expiry are addressed in stage 5.

### Installations from before the database roles

In an older installation, the tables belong to the single database user used until now. After `npm run db:roles`, a database administrator hands them to the owner once:

```sql
REASSIGN OWNED BY <old user> TO attendance_owner;
```

Run it in the application's database. Then set the three URLs and run `npm run migrate`, which gives the rights to the other roles. Take a backup before.

## First administrator

On the server, run the command by hand in an interactive terminal, never from a deploy script or CI:

```sh
npm run create-admin -- <username>
```

The temporary password is printed once. Change it at first login within 24 hours; it expires after that.

If an administrator can no longer log in (a forgotten password, or a temporary password that expired), run this on the server, also by hand in an interactive terminal:

```sh
npm run recover-admin -- <username>
```

It works only for active administrator accounts; another administrator has to reactivate a deactivated one first. It prints a new temporary password once, ends that account's sessions and records `password.reset` with the actor `cli:recover-admin` in the audit log.

## Set up rooms and residents

Sign in as an administrator and open **Zimmer und Bewohner** (`/rooms`) to add rooms with unique names and position numbers. The position determines the order used by the attendance check. Use **Bewohnerkonto anlegen** (`/residents/new`) to create a resident's account and record together, choose the resident's room, and give the temporary password to the resident to change at first login. Use this form for resident accounts so each account has a resident record and appears in the check. The general account form creates administrator and educator accounts only.

Only administrators can reset another account's password; users change their own password after logging in.

On the account list (`/accounts`), administrators deactivate and reactivate other accounts and change roles between educator and administrator, and the application always keeps at least one active administrator.

## Export and erasure

Only administrators can export or erase. Educators and residents get 403, and the refusal is recorded as `access.denied`.

### Export

On the account list, every account that isn't erased has the button **Auskunft (JSON)**, including the administrator's own account. The erasure page has it too. It downloads one file `auskunft-<YYYY-MM-DD>.json` (the date in Vienna). The server builds the file in memory, never writes it to disk or to the log, and sends it with `Cache-Control: no-store`. Each export writes one `account.exported` audit entry with the administrator and the account, and no other details. If that entry can't be written, no file is sent.

The file lists everything still stored about the person, including rows past their retention period that the retention command hasn't deleted yet. Times are in UTC (ISO 8601), dates are `YYYY-MM-DD`. Fields:

| Field | Meaning |
|---|---|
| `format` | Always `auskunft-1`, the version of this layout. |
| `erstellt_am` | When the file was made. |
| `konto` | The account: `benutzername`, `rolle` (`Bewohner/in`, `Erzieher/in` or `Administrator/in`), `angelegt_am` (created), `geaendert_am` (last changed), `deaktiviert_am` (deactivated, or `null`). |
| `bewohnerdaten` | Residents only, otherwise `null`: `vorname`, `nachname`, `zimmer` (room name), `angelegt_am`. |
| `kontrollen` | Residents: their marks with `datum` (check date), `status` (`anwesend` or `abwesend`), `quelle` (always `von Erzieher/in bestätigt`) and `zeit`. Empty for staff. |
| `korrekturen` | Residents: corrections of their marks with `datum`, `vorher` and `nachher` (the states), `grund` (the reason) and `zeit`. Empty for staff. |
| `selbstmeldungen` | Residents: their own reports with `zeit`, `meldung` (`außer Haus` or `zurück im Haus`) and `quelle` (always `selbst gemeldet`). Empty for staff. |
| `entschuldigte_abwesenheiten` | Residents: their excused absences with `von`, `bis`, `eingetragen_am` (recorded), `storniert_am` (cancelled) and `beendet_am` (ended early), each `null` if not set. Empty for staff. |
| `eigene_kontrollen` | Staff: marks they set, with `datum`, `status` and `zeit`. Empty for residents. |
| `eigene_korrekturen` | Staff: corrections they made, with `datum`, `vorher`, `nachher`, `grund` and `zeit`. Empty for residents. |
| `eigene_abwesenheitseintraege` | Staff: excused absences they handled, with `von`, `bis`, `aktion` (`eingetragen`, `storniert` or `beendet`) and `zeit`. Empty for residents. |
| `protokoll` | Audit entries about the person: `aktion` (the audit action), `zeit` and `rolle`, which is `selbst` when the person did it and `betroffen` when it was done to them. |

The file never holds a password hash, the state of a temporary password, a session, a CSRF token or a known device. Audit details and other people's account IDs are never copied. A resident's file holds no staff username or ID and nothing about other residents. A staff file holds no resident name, username or ID.

### Erasure

Only a deactivated account can be erased, and never your own. On the account list, a deactivated account has the link **Löschen …**. The page shows the username, the role and when the account was deactivated, and has the export button. Type the account's username and press **Endgültig löschen**. The database checks again, under the administrator lock and the retention lock, that you are an active administrator, that the account is deactivated and not erased, that the username matches, and that at least one active administrator remains. If a retention run is going on, try again later. Erasure can't be undone.

- A resident's account is deleted with their resident record, marks, corrections, reports, excused absences, sessions and known devices.
- An educator or administrator account becomes a placeholder named `geloescht-` and 8 random hexadecimal digits. Nobody can log in with it, and its sessions and known devices are deleted. The marks, corrections and excused absences that person recorded stay and point to the placeholder. The list shows it as **gelöscht** with no buttons.
- Audit entries are neither deleted nor changed. They stay until the audit retention period ends. The erasure itself writes `account.erased` with the administrator's account ID, the erased account's ID and its role, and no name.
- Backups still hold the data until they expire. Backups are part of stage 5.

The tests include one in a real browser. It uses an installed Google Chrome, or Microsoft Edge if Chrome is missing, and downloads nothing.

Start the application with:

```sh
npm start
```

The server listens on `127.0.0.1:3000` by default. Behind a reverse proxy, set `TRUST_PROXY` to the number of proxies in front of the app (usually `1`), so that login limits count the visitor's real address. Leave it `false` without a proxy. Configuration defaults to `http://localhost:3000` for `PUBLIC_ORIGIN` outside production.

- [docs/requirements.md](docs/requirements.md): what it must do, in which stages, and what is still open
- [CLAUDE.md](CLAUDE.md): the rules for every agent

AI agents plan, build and review the work with the workflows from [ai-testing](https://github.com/LukaRelic/ai-testing). The owner approves every plan. Results merge by themselves once the tests pass and the other agent has approved them.

**This repository is public.** Never put real names, real data or secrets in code, issues, chats or pull requests.
