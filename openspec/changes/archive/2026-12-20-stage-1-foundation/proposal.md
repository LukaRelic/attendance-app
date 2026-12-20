# Proposal

## Why

The facility records attendance on paper. Before rooms, residents and the 8 p.m. check can be built, the application needs a secure base: a project that builds and tests itself, a database, accounts, login, roles and an audit log. This is stage 1 ("Foundation") of `docs/requirements.md`, with the open account questions settled in issue #1.

## What Changes

- Project setup: Node 24 and TypeScript, a server-rendered web app, linting, type checks and tests, all run by `npm run check`.
- A plain PostgreSQL database with versioned SQL migrations and no vendor-specific services.
- Accounts with one of three fixed roles: administrator, educator, resident. Administrators create every account and assign the username. There is no self-registration and no email.
- A one-off command run by hand on the server that creates the first administrator. It prints a temporary password once to the terminal and refuses to run if any administrator exists.
- Login with Argon2id password hashes, new session on every login (session-fixation protection), idle and absolute session timeouts, logout and rate limits on failed logins.
- Password reset with a one-time temporary password that expires after 24 hours. A reset ends all of the user's sessions, and the server allows nothing but a password change until the temporary password has been replaced. Educators may reset residents' passwords only; administrators may reset anyone's.
- Users change their own password.
- CSRF protection on every state-changing request, and security headers on every response.
- Role checks on the server for every protected route, with tests showing the wrong role is refused.
- An append-only audit log for sensitive actions, protected against update and delete by the database.
- A German-only interface with all text in a translation file from the start.

### Covered requirements

From `docs/requirements.md`: Security (Argon2id, secure sessions with fixation protection, server-side role checks, validated input, encoded output, parameterized queries, XSS and CSRF protection, rate limits, secure password reset, audit logs, secrets in environment variables); Privacy (collect as little as possible: accounts store a username, role and password hash only); Tests (unit, integration, database, input validation and security tests; educators can't do administrators' work); Operation (database migrations). Open questions settled: how accounts are created and who resets passwords (issue #1), interface language (German), offline mode (none).

### Left out (smallest version)

- Rooms, resident profiles with names, and the 8 p.m. check: stage 2. The "connection lost" banner and the rule that a mark is never shown as saved unless the server confirmed it belong there, because stage 1 saves nothing a user could mistake for an attendance mark. Stage 1 uses plain HTML form posts, so a lost connection shows the browser's error, never a success page.
- Residents' leaving and returning: stage 3.
- Deactivating, renaming or deleting accounts, an audit-log viewer, finer permissions, retention and deletion jobs, data export: stage 4.
- Browser end-to-end tests: stage 2, when there is a main task to test. Stage 1 tests the HTTP routes against a real database.
- Hosting, HTTPS termination, backups, monitoring: stage 5. Email reset may be reconsidered then, once a mail provider is chosen.
- Client-side JavaScript, multi-factor authentication, password breach lists, account lockout by an administrator.

## Capabilities

### New Capabilities

- `user-accounts`: accounts, usernames, the three roles, account creation by administrators, the first-administrator command, and who may reset whose password.
- `authentication`: login, password hashing, sessions, logout, rate limits, temporary passwords and forced password change, and CSRF protection.
- `access-control`: server-side role checks for every protected route and how refusals behave.
- `audit-log`: what is recorded, what is never recorded, and the append-only guarantee.
- `localization`: German interface text kept in a translation file.

### Modified Capabilities

None. There are no existing specs.

## Impact

- New code under `src/`, `migrations/` and `test/`; new `tsconfig.json`, `eslint.config.js`, `.env.example`; `package.json` scripts and dependencies; `README.md` gains setup and operator instructions.
- New dependencies, all installed in task group 1 (see `design.md` for versions and reasons): `fastify`, `@fastify/formbody`, `@fastify/cookie`, `eta`, `pg`, `argon2`; dev: `typescript`, `@types/node`, `@types/pg`, `eslint`, `@eslint/js`, `typescript-eslint`.
- From group 2 on, `npm run check` needs a PostgreSQL database. CI and the agent environments must provide one (see below).

## Needed from the owner

Agents may not change `.github/` or the shared workflows, so these must come from the owner:

1. **Before group 2 starts:** a PostgreSQL 17 service in `.github/workflows/ci.yml`, with `DATABASE_URL` set for the `npm run check` step (for example `postgres://app:app@localhost:5432/app_test`, invented test credentials only). The same database and variable are needed where agents run `npm run check`: `.github/workflows/copilot-setup-steps.yml` (or `.github/actions/setup/action.yml`) and the shared `claude-implement.yml` workflow that `router.yml` calls. Without it the database tests fail in CI by design, rather than being skipped.
2. **Confirm** that a temporary password lives 24 hours, and that a session forced to change its password lives 15 minutes (see `design.md`). Both are constants that are easy to change.
3. **Decide** how a lost first-administrator password is recovered. The plan documents one way: a person with database access deletes the unused administrator row and runs the command again. Anyone with database access can already do more than that, so it opens no new door, but the owner should approve it.

To be decided or approved by management or the data protection officer:

4. **Audit log scope:** which actions are recorded. The plan records account creation, the first-administrator command, password resets and changes, successful and failed logins (with the user's internal ID when the username exists, never the typed username or password), logouts and refused access. No IP addresses.
5. **Audit log retention:** how long entries are kept, and who may read them. Until stage 4 they are kept indefinitely and readable only with database access.
6. **Retention of technical data:** sessions are deleted when they expire, and failed-login counters after 15 minutes. These hold a pseudonymised (hashed) IP address and username.
7. **Handing over temporary passwords:** how administrators and educators pass a temporary password to a resident (for example on paper, in person), given that some residents are probably minors.
8. **Information for account holders:** the privacy notice that tells residents and staff which account data is stored and why, and the legal basis for it.
9. **Password policy:** at least 12 characters, at most 128, not equal to the username, no other composition rules.
