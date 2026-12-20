# Tasks

Each group is one issue and one pull request. Read `proposal.md`, `design.md` and `specs/` first; section numbers below refer to `design.md`.

## 1. Project setup, dependencies and app skeleton

Agent: copilot
Depends on: none

- [x] 1.1 Install exactly the dependencies in design section 1 (runtime: `fastify`, `@fastify/formbody`, `@fastify/cookie`, `eta`, `pg`, `argon2`; dev: `typescript`, `@types/node`, `@types/pg`, `eslint`, `@eslint/js`, `typescript-eslint`) and commit the updated `package-lock.json`; verify `npm ci` succeeds on a clean checkout
- [x] 1.2 Set `"type": "module"` and every script from design section 3 in `package.json`, add `tsconfig.json` (section 2) and `eslint.config.js` with `no-console: "error"` (section 3); verify `npm run lint` and `npm run typecheck` pass and `npm run check` runs lint, type check and tests in that order
- [x] 1.3 Add `.env.example` listing the variable names from design section 5 without real values, and `src/config.ts` with `loadConfig(env)`; verify by unit tests that a missing `DATABASE_URL` fails with a message naming the variable but not any value, and that the defaults match the table
- [x] 1.4 Add `src/i18n/index.ts` and `src/i18n/de/common.json` (section 17); verify by unit tests that `t()` replaces placeholders and throws `Missing translation: <key>` for an unknown key, and add the test that fails on missing or unused keys across `src/**/*.ts` and `src/views/*.eta`
- [x] 1.5 Add `src/http/app.ts` with `buildApp(options)`, `src/http/render.ts`, `src/views/layout.eta` (`lang="de"`), `src/views/home.eta`, `src/views/error.eta`, `src/public/app.css` and `src/server.ts`; `GET /` renders a German placeholder page and `GET /static/app.css` serves the stylesheet; verify with `app.inject()` tests (no database)
- [x] 1.6 Add `src/http/security.ts` with the headers from section 16, the logger serializers and generic error handler from section 15; verify by tests that every header is present, that a route throwing an error returns the German error page with status 500 and no stack trace, and that captured log lines contain only method, route pattern and status code
- [x] 1.7 Add the access declaration check in `src/http/access.ts` (section 8, group 1 part): routes without a valid `config.access` make `buildApp` throw, `public` routes run, any other route answers 401; verify by tests for each case
- [x] 1.8 Add the template rule from section 17: a test fails if any `.eta` file uses `<%~` other than `<%~ it.body %>` or `<%~ include(`; and a test renders a hostile string such as `<script>alert(1)</script>` through a template and finds it escaped
- [x] 1.9 Replace the README's setup section with how to install, run `npm run check` and start the app; verify the commands it lists exist in `package.json`

## 2. Database and migrations

Agent: copilot
Depends on: 1

- [x] 2.1 Add `src/db/pool.ts` with `createPool`, `withTransaction` and the `Queryable` type exactly as in design section 7; verify by a database test that `withTransaction` commits on success and rolls back when the callback throws
- [x] 2.2 Add `src/db/migrate.ts` and `src/cli/migrate.ts` (section 6); verify by a database test that running `migrate` twice applies `0001_initial` once and returns an empty list the second time
- [x] 2.3 Add `migrations/0001_initial.sql` exactly as in design section 6, including the trigger that rejects UPDATE, DELETE and TRUNCATE on `audit_log`; verify by database tests that each of those statements raises an error, that an unknown `action` and an invalid `role` or `username` are rejected by the checks, and that deleting a user leaves its audit entries with the same IDs
- [x] 2.4 Add `test/helpers/db.ts` with `createTestDatabase()` (section 18); verify that two test files run in parallel in separate schemas, and that the helper throws "DATABASE_URL is required for database tests" when the variable is missing
- [x] 2.5 Document in the README how to start a local PostgreSQL for development and tests (for example a `docker run` command with invented credentials), set `DATABASE_URL` and run `npm run migrate`; verify `npm run check` passes with the documented setup

## 3. Passwords, audit log and account repository

Agent: copilot
Depends on: 2

- [x] 3.1 Add `src/accounts/username.ts` with `normalizeUsername` and `isValidUsername` (section 7); verify by unit tests that `Mia.Muster` normalizes to `mia.muster`, and that `ab`, 33 characters, `a b`, `<script>` and `x'; drop table users;--` are invalid
- [x] 3.2 Add `src/auth/passwords.ts` (sections 7 and 11); verify by unit tests that hashes start with `$argon2id$` and carry `m=19456,t=2,p=1`, that `verifyPassword` accepts the right and rejects a wrong password, that NFC and NFD forms of the same password both verify, that temporary passwords match `^[a-hjkmnp-z2-9]{6}-[a-hjkmnp-z2-9]{6}-[a-hjkmnp-z2-9]{6}$` and 1000 of them are distinct, and that `checkNewPassword` returns `too_short` at 11, `too_long` at 129 code points and `equals_username` ignoring case
- [x] 3.3 Add `src/audit/audit.ts` with `recordAudit` (section 7); verify by database tests that an entry is stored with its actor, label, target and details, that an entry inside a rolled-back transaction does not exist, and that an unknown action fails
- [x] 3.4 Add `src/accounts/repository.ts` (section 7); verify by database tests that `createAccount` stores a lowercased username, an Argon2id hash and `must_change_password = true` with an expiry 24 hours ahead and returns the plain temporary password only in its result, that a duplicate username in another case throws `UsernameTakenError`, that `listAccounts` filters by role, that `anyAdministratorExists` reflects the table, and that `issueTemporaryPassword` replaces the hash, resets `temp_password_used_at`, sets a new expiry and deletes every session row of that user only

## 4. Sessions, login, CSRF, role checks and password change

Agent: claude
Depends on: 3

- [x] 4.1 Add `src/auth/sessions.ts` and finish `src/http/access.ts` (design sections 8 and 9): session loading with idle and absolute expiry, role checks from the database, 401/303 for missing sessions, 403 plus an `access.denied` audit entry for wrong roles, and the forced-change restriction; verify by HTTP tests with a temporary test route for each role, including a role changed in the database taking effect on the next request
- [x] 4.2 Add `src/http/csrf.ts` (section 8, step 2); verify by HTTP tests that a POST without a token, with another session's token, or with a foreign `Origin` gets 403 and changes nothing, and that a login POST without the pre-login token gets 403 without checking the password
- [x] 4.3 Add `src/auth/rate-limit.ts` and `src/auth/routes.ts` with `GET /login`, `POST /login` and `POST /logout` (sections 10 and 13), views and `src/i18n/de/auth.json`; verify by HTTP tests the login, the identical response for an unknown username and a wrong password, 400 for oversized input, session fixation (a planted cookie is unusable after login and a new identifier is set), cookie attributes, idle and absolute expiry (by moving timestamps in the database), logout, the 429 at the 11th attempt and recovery after 15 minutes, and that a failed login with an unknown username writes an audit entry without the username
- [x] 4.4 Add temporary-password login and `GET /password` and `POST /password` (sections 10, 11 and 13); verify by HTTP tests that an expired or already used temporary password fails with the generic message, that every other route is blocked during a forced change and that session ends after 15 minutes, that a wrong current password, 11 characters or the username as password are refused with German messages, and that a successful change rotates the session, ends other sessions and records `password.changed`
- [x] 4.5 Add `test/helpers/app.ts` with `buildTestApp`, `createUser` and `login` (section 18) and use it in the tests of this group; verify the next group can log in as each role with one call

## 5. Account pages and password reset

Agent: claude
Depends on: 4

- [x] 5.1 Add `src/accounts/routes.ts` with `GET /accounts`, `GET /accounts/new` and `POST /accounts` (design section 12), views, `src/i18n/de/accounts.json`, and links on the start page by role; verify by HTTP tests that an administrator creates an account of each role and sees its temporary password once with `Cache-Control: no-store`, that invalid, taken and unknown-role input gets 400 and creates nothing, that `account.created` is recorded, and that educators see only residents in the list
- [x] 5.2 Add `canResetPassword` and `POST /accounts/:id/password-reset` (section 12); verify by unit tests of `canResetPassword` for every pair of actor and target role and the own account, and by HTTP tests that an administrator resets an educator and another administrator, an educator resets a resident, all existing sessions of the target end, the old password stops working, and `password.reset` is recorded with the actor and target IDs
- [x] 5.3 Add the refusal tests the requirements ask for: an educator resetting an educator's password and an educator resetting an administrator's password both get 403 and leave the target's hash, temporary-password columns and sessions unchanged and record `access.denied`; a forged `role` field does not help; a resident gets 403 for resetting another resident, for the account list and for the creation form; an educator gets 403 for `GET /accounts/new` and `POST /accounts`; and requests without a session get 303 or 401
- [x] 5.4 Add a log test that runs a login, an account creation, a reset and a forced server error with a captured log stream, then asserts that no username, password, temporary password, cookie value or CSRF token appears in any log line

## 6. First-administrator command

Agent: copilot
Depends on: 3

- [x] 6.1 Add `src/cli/create-admin.ts` with `bootstrapAdministrator` and the entry-point wrapper (design section 14) and `src/i18n/de/cli.json`; verify by database tests that it creates an administrator with a temporary password on an empty database, records exactly one `account.bootstrapped` entry with actor label `cli:create-admin`, no actor ID and no password in any column, and refuses with `administrator_exists` when any administrator exists, including one that has never logged in
- [x] 6.2 Verify concurrency by a database test that starts two `bootstrapAdministrator` calls at once on an empty database and finds exactly one administrator and one refusal
- [x] 6.3 Verify the wrapper by tests that spawn `node src/cli/create-admin.ts` with piped standard output: it exits with a non-zero status, writes a German error to standard error, prints no password and creates no account; and that a wrong number of arguments or an invalid username exits with status 2
- [x] 6.4 Document in the README, for operators: run the command by hand in an interactive terminal on the server, never in a deploy script or CI; the password appears once and must be changed at first login within 24 hours; and the recovery step from design section 14 for an expired, unused first administrator; verify the documented command matches the `create-admin` script

## Workflow follow-up

- The owner adds PostgreSQL to CI and the agent environments before group 2 starts (proposal, "Needed from the owner" 1).
- Archive the change after all groups are merged and the owner has tried the result.
