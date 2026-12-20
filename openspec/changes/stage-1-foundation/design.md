# Design

## Context

The repository is empty apart from `package.json` (Node 24, `npm run check` runs `node --test`), the CI workflow and the agent setup. See `proposal.md` for why and what. The behaviour is specified in `specs/`. This file settles what the six task groups share, because their agents cannot talk to each other.

Constraints that shape the design:

- Agents cannot install packages, so every dependency is installed in group 1.
- Agents cannot change `.github/`, so CI gets PostgreSQL from the owner (proposal, "Needed from the owner" 1).
- Personal data, probably of minors: least data, no secrets in logs, server-side checks everywhere.

## Goals / Non-Goals

**Goals:**

- Few moving parts that a reviewer can read in one sitting: server-rendered HTML, no client JavaScript, no build step.
- Security mechanisms implemented once, in one place, and applied to every route by default.
- A database test setup that runs the same in CI, for agents and locally.

**Non-Goals:**

- A JSON API or single-page app. Later stages can add one behind the same access checks.
- Horizontal scaling. All state is in PostgreSQL, so it would work, but it is not tested.
- Production hardening of the database role (a non-owner role for the app). That is stage 5.

## Decisions

### 1. Stack and dependencies

| Package | Kind | Why | Alternatives considered |
|---|---|---|---|
| `fastify` (5.x) | runtime | Small, well-maintained HTTP framework with built-in JSON-schema input validation and a safe logger (pino) with serializers. | Express: no built-in validation, older hook model. Plain `node:http`: too much to hand-write. |
| `@fastify/formbody` (8.x) | runtime | Parses HTML form posts. | Hand-written parser. |
| `@fastify/cookie` (11.x) | runtime | Reads and sets cookies with correct attributes. | Hand-written. |
| `eta` (3.x or later) | runtime | Small template engine that escapes output by default. | Nunjucks (larger), hand-written tagged templates (easy to get escaping wrong). |
| `pg` (8.x) | runtime | The standard PostgreSQL driver, parameterized queries. | ORMs and query builders: more to learn, not needed for six tables. |
| `argon2` (0.4x) | runtime | Argon2id with prebuilt binaries. | `node:crypto.argon2` exists in recent Node 24 releases but is still experimental. `@node-rs/argon2`: also fine; `argon2` is more widely used. |
| `typescript` (5.x) | dev | `tsc --noEmit` type check. | — |
| `@types/node`, `@types/pg` | dev | Types. | — |
| `eslint` (9.x), `@eslint/js`, `typescript-eslint` (8.x) | dev | Linting with type information. | — |

No other dependency is allowed in this stage. Exact versions are whatever is current when group 1 installs them; `package-lock.json` records them.

Not used, on purpose: a rate-limit plugin (the limit must count per username as well as per IP and survive restarts, so it lives in PostgreSQL), a session plugin (we need to end all sessions of a user and store only hashes), a CSRF plugin and `helmet` (a few lines each, shown below), a migration tool (one small runner).

### 2. TypeScript without a build step

Node 24 runs `.ts` files directly by stripping types. `package.json` gets `"type": "module"`. `tsconfig.json` uses `"noEmit": true`, `"strict": true`, `"module": "nodenext"`, `"target": "es2024"`, `"erasableSyntaxOnly": true`, `"verbatimModuleSyntax": true`, `"allowImportingTsExtensions": true`, `"noUncheckedIndexedAccess": true`. Imports use the `.ts` extension. No enums, namespaces or parameter properties (they are not erasable). Alternative: compile with `tsc` to `dist/`; rejected because it adds a step agents and CI must get right, for no gain here.

### 3. Scripts

```json
"start": "node src/server.ts",
"migrate": "node src/cli/migrate.ts",
"create-admin": "node src/cli/create-admin.ts",
"lint": "eslint .",
"typecheck": "tsc --noEmit",
"test": "node --test --test-concurrency=4 \"test/**/*.test.ts\"",
"check": "npm run lint && npm run typecheck && npm test"
```

Group 1 adds all of them, even those whose files come later. ESLint uses the flat config `eslint.config.js` with `@eslint/js` recommended and `typescript-eslint` `recommendedTypeChecked`, plus `no-console: "error"` everywhere, so nothing is logged by accident. CLI output goes through `process.stdout.write` and `process.stderr.write`.

### 4. File layout

```
migrations/0001_initial.sql
src/
  server.ts                 starts the app from the environment
  config.ts                 loadConfig(env): Config
  http/app.ts               buildApp(options): Promise<FastifyInstance>
  http/security.ts          security headers, error handler, logger options
  http/access.ts            access declarations, session loading, role checks, forced change
  http/csrf.ts              CSRF tokens and origin check
  http/render.ts            render(reply, view, data) with t() and csrf token
  i18n/index.ts             t(key, params?)
  i18n/de/common.json       layout, errors, home       (group 1)
  i18n/de/auth.json         login, logout, password    (group 4)
  i18n/de/accounts.json     account pages and reset    (group 5)
  i18n/de/cli.json          first-administrator command (group 6)
  views/*.eta               templates
  public/app.css            the only stylesheet
  db/pool.ts                createPool, withTransaction, Queryable type
  db/migrate.ts             migrate(pool)
  auth/passwords.ts         hashing, temporary passwords, password rules
  auth/sessions.ts          session store
  auth/rate-limit.ts        failed-login counters
  audit/audit.ts            recordAudit
  accounts/username.ts      normalizeUsername, isValidUsername
  accounts/repository.ts    account queries
  accounts/routes.ts        account pages and password reset
  auth/routes.ts            login, logout, change password
  cli/migrate.ts
  cli/create-admin.ts
test/
  helpers/db.ts             createTestDatabase()
  helpers/app.ts            buildTestApp(), createUser(), login()
  unit/ db/ http/ cli/      *.test.ts
```

One translation file per area, so groups that run in parallel never edit the same file.

### 5. Configuration

`src/config.ts` reads the environment once and fails at startup with the name (never the value) of a missing or invalid variable. `.env.example` lists the names.

| Variable | Default | Meaning |
|---|---|---|
| `DATABASE_URL` | required | PostgreSQL connection string. A secret. |
| `PORT` | `3000` | HTTP port. |
| `HOST` | `127.0.0.1` | Listen address. |
| `NODE_ENV` | `production` | `development`, `test` or `production`. |
| `PUBLIC_ORIGIN` | required in production, `http://localhost:3000` otherwise | Expected `Origin` of form posts. |
| `COOKIE_SECURE` | `true` in production, `false` otherwise | Secure cookies and `__Host-` cookie names. |
| `TRUST_PROXY` | `false` | Whether to take the client IP from `X-Forwarded-For`. Stage 5 sets it behind its proxy. |

No session or signing secret is needed: session identifiers are random and stored hashed, and CSRF tokens are compared with server-side or cookie values.

### 6. Database

Plain PostgreSQL 15 or later (CI uses 17), no extensions (`gen_random_uuid()` is built in). Migrations are numbered SQL files in `migrations/`. `migrate(pool)` creates `schema_migrations(version text primary key, applied_at timestamptz not null default now())`, applies missing files in name order, each in its own transaction, and returns the applied versions. The server never migrates on start; operators run `npm run migrate`. Every query uses parameters (`client.query(text, values)`); building SQL from input is never allowed.

`migrations/0001_initial.sql`:

```sql
CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  username text NOT NULL UNIQUE CHECK (username ~ '^[a-z0-9._-]{3,32}$'),
  role text NOT NULL CHECK (role IN ('administrator', 'educator', 'resident')),
  password_hash text NOT NULL,
  must_change_password boolean NOT NULL,
  temp_password_expires_at timestamptz,
  temp_password_used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (must_change_password = (temp_password_expires_at IS NOT NULL))
);

CREATE TABLE sessions (
  id_hash bytea PRIMARY KEY,            -- SHA-256 of the token in the cookie
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  csrf_token text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL       -- absolute end
);
CREATE INDEX sessions_user_id_idx ON sessions (user_id);

CREATE TABLE login_failures (
  key_hash bytea NOT NULL,              -- SHA-256 of 'u:' || username or 'ip:' || address
  failed_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX login_failures_key_idx ON login_failures (key_hash, failed_at);

CREATE TABLE audit_log (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  action text NOT NULL CHECK (action IN (
    'account.bootstrapped', 'account.created', 'password.reset', 'password.changed',
    'login.succeeded', 'login.failed', 'login.rate_limited', 'logout', 'access.denied')),
  actor_user_id uuid,                   -- no foreign key: entries outlive accounts
  actor_label text CHECK (actor_label IN ('cli:create-admin')),
  target_user_id uuid,                  -- no foreign key, same reason
  details jsonb NOT NULL DEFAULT '{}',
  CHECK (actor_user_id IS NULL OR actor_label IS NULL)
);
-- A trigger function raising an exception, attached BEFORE UPDATE OR DELETE
-- (FOR EACH ROW) and BEFORE TRUNCATE (FOR EACH STATEMENT) on audit_log.
```

`users.username` is stored lowercased, so `UNIQUE` is case-insensitive in effect. A user with `must_change_password = true` holds a temporary password in `password_hash`.

### 7. Shared module interfaces

Groups build these exact signatures; later groups import them.

```ts
// src/db/pool.ts (group 2)
export type Queryable = Pick<pg.Pool | pg.PoolClient, 'query'>;
export function createPool(databaseUrl: string): pg.Pool;
export function withTransaction<T>(pool: pg.Pool, fn: (client: pg.PoolClient) => Promise<T>): Promise<T>;

// src/db/migrate.ts (group 2)
export function migrate(pool: pg.Pool): Promise<string[]>;

// src/accounts/username.ts (group 3)
export function normalizeUsername(input: string): string;      // trim + lowercase
export function isValidUsername(normalized: string): boolean;   // /^[a-z0-9._-]{3,32}$/

// src/auth/passwords.ts (group 3)
export const TEMP_PASSWORD_TTL_MS = 24 * 60 * 60 * 1000;
export function hashPassword(password: string): Promise<string>;
export function verifyPassword(hash: string, password: string): Promise<boolean>;
export function verifyAgainstDummy(password: string): Promise<false>; // equal timing for unknown users
export function generateTemporaryPassword(): string;
export type PasswordProblem = 'too_short' | 'too_long' | 'equals_username';
export function checkNewPassword(password: string, username: string): PasswordProblem | null;

// src/audit/audit.ts (group 3)
export type AuditAction = 'account.bootstrapped' | 'account.created' | 'password.reset'
  | 'password.changed' | 'login.succeeded' | 'login.failed' | 'login.rate_limited'
  | 'logout' | 'access.denied';
export interface AuditEntry {
  action: AuditAction;
  actorUserId?: string | null;
  actorLabel?: 'cli:create-admin' | null;
  targetUserId?: string | null;
  details?: Record<string, string | number | boolean>;
}
export function recordAudit(db: Queryable, entry: AuditEntry): Promise<void>;

// src/accounts/repository.ts (group 3)
export type Role = 'administrator' | 'educator' | 'resident';
export const ROLES: readonly Role[];
export interface Account {
  id: string; username: string; role: Role; passwordHash: string;
  mustChangePassword: boolean; tempPasswordExpiresAt: Date | null; tempPasswordUsedAt: Date | null;
}
export function createAccount(db: Queryable, input: { username: string; role: Role }):
  Promise<{ account: Account; temporaryPassword: string }>;  // throws UsernameTakenError, InvalidUsernameError
export function findAccountById(db: Queryable, id: string): Promise<Account | null>;
export function findAccountByUsername(db: Queryable, username: string): Promise<Account | null>;
export function listAccounts(db: Queryable, roles: readonly Role[]): Promise<Pick<Account, 'id' | 'username' | 'role'>[]>;
export function issueTemporaryPassword(db: Queryable, userId: string): Promise<string>;
  // new hash, must_change_password = true, expires = now + TTL, used_at = null,
  // and DELETE FROM sessions WHERE user_id = $1, in the caller's transaction
export function anyAdministratorExists(db: Queryable): Promise<boolean>;
```

```ts
// src/http/app.ts (group 1, extended by 4 and 5)
export interface AppOptions { config: Config; pool?: pg.Pool; logStream?: NodeJS.WritableStream }
export function buildApp(options: AppOptions): Promise<FastifyInstance>;

// Every route declares its access rule (group 1 enforces the declaration):
fastify.get('/accounts', { config: { access: ['administrator', 'educator'] } }, handler);
fastify.get('/login', { config: { access: 'public' } }, handler);
// After group 4: request.user is { id, username, role, mustChangePassword } or null,
// request.session is { idHash, csrfToken } or null.
```

Methods that change state are `POST` only; there are no `PUT`/`DELETE` routes because HTML forms cannot send them.

### 8. Request pipeline

One global `preHandler` chain in `src/http/access.ts` and `src/http/csrf.ts`, in this order:

1. **Load session.** Read the session cookie, hash it, and in one query update `last_seen_at` and return the session joined with its user, only if `last_seen_at > now() - 30 minutes` and `expires_at > now()`. The role always comes from this query.
2. **CSRF** (POST only). If an `Origin` header is present and differs from `PUBLIC_ORIGIN`, refuse with 403. With a session, `_csrf` in the form must equal `sessions.csrf_token`. Without one (login), `_csrf` must equal the pre-login CSRF cookie, set when the login page is shown. Compare with `crypto.timingSafeEqual`. A failure answers 403 without running the route.
3. **Access.** `public` routes continue. Otherwise, no user: GET → 303 to `/login`, else 401. Wrong role: 403, an `access.denied` audit entry with `{ method, route }` (the route pattern, never the actual URL), and the German error page.
4. **Forced change.** If `user.mustChangePassword`, only `GET /password`, `POST /password` and `POST /logout` continue. Other GETs → 303 to `/password`, other requests → 403.

Group 1 builds step 3 for `public` routes only (any other route answers 401 until group 4) and the start-up check: an `onRoute` hook throws if a route has no valid `config.access`. Group 4 adds steps 1, 2 and 4 and the rest of step 3.

### 9. Sessions and cookies

- Token: 32 bytes from `crypto.randomBytes`, base64url, in the cookie; the database stores `sha256(token)`.
- Cookie: `__Host-session` when `COOKIE_SECURE`, else `session`; `HttpOnly`, `SameSite=Strict`, `Path=/`, no `Max-Age` (ends with the browser). Pre-login CSRF cookie: `__Host-csrf` or `csrf`, same attributes.
- Login always deletes the session row of any session cookie the browser sent, then creates a new row and cookie.
- Normal sessions: `expires_at = now() + 12 hours`, idle limit 30 minutes. Sessions after a temporary-password login: `expires_at = now() + 15 minutes`.
- Password change: delete every session of the user, create a new one, set the cookie.
- Expired session and failure rows are deleted at each login attempt (`DELETE ... WHERE expires_at < now()` and `failed_at < now() - interval '15 minutes'`). No background job is needed.

### 10. Login

1. Validate the body with a Fastify schema: `username` 1–64 characters, `password` 1–128 characters, `_csrf` string. Oversized input gets 400 before any hashing.
2. Rate limit: count `login_failures` rows for `sha256('u:' + normalized username)` and for `sha256('ip:' + request.ip)` in the last 15 minutes. At 10 or 100: answer 429 without checking the password and record `login.rate_limited` with `{ scope: 'username' | 'ip' }` and the target ID if the username exists.
3. Find the account. If none, call `verifyAgainstDummy` so timing matches.
4. If the password is wrong, or the account holds a temporary password that is expired or already used: insert two `login_failures` rows (username key, IP key), record `login.failed` with `{ reason: 'credentials' | 'temporary_password_invalid' }` and the target ID if the account exists, and show the generic message with status 401.
5. On success with a temporary password: `UPDATE users SET temp_password_used_at = now() WHERE id = $1 AND temp_password_used_at IS NULL RETURNING id`; if no row comes back, treat it as step 4. This makes one-time use atomic.
6. Delete the username key's failure rows, rotate the session (section 9), record `login.succeeded` with `{ temporary: boolean }`, redirect 303 to `/` (or `/password` when a change is forced).

Generic failure message (in `auth.json`): "Anmeldung fehlgeschlagen. Bitte prüfen Sie Benutzername und Passwort. Ein temporäres Passwort gilt nur einmal und nur 24 Stunden."

### 11. Passwords

- Argon2id with `memoryCost: 19456` (KiB), `timeCost: 2`, `parallelism: 1` (the OWASP minimum). Passwords are NFC-normalized before hashing and checking.
- Temporary password: 18 characters drawn with `crypto.randomInt` from `abcdefghjkmnpqrstuvwxyz23456789` (31 symbols, no look-alikes), shown and typed as three groups of six joined by hyphens (`abcdef-ghjkmn-pqrstu`); the hyphens are part of the password. 18 × log2(31) ≈ 89 bits.
- New password rules: 12 to 128 code points, not equal to the username ignoring case, and not equal to the current password (checked with `verifyPassword` against the current hash). Composition rules are not used, following current NIST guidance.
- Changing one's own password needs the current password, except in a forced change, where the short-lived session already proves it.
- Pages showing a temporary password send `Cache-Control: no-store` and show it once; it is never stored in plain text, logged or put in a URL.

### 12. Accounts and reset routes (group 5)

| Method and path | Access | Behaviour |
|---|---|---|
| `GET /` | all roles | Start page: username, role, links allowed for the role. |
| `GET /accounts` | administrator, educator | Administrators: all accounts. Educators: residents only. Each row has a reset form, except the user's own row and, for educators, rows they may not reset (there are none in their list). |
| `GET /accounts/new` | administrator | Form: username, role. |
| `POST /accounts` | administrator | Creates the account in one transaction with `account.created { role }`. 400 with the form for invalid or taken usernames. Success page shows the temporary password once. |
| `POST /accounts/:id/password-reset` | administrator, educator | Body: `_csrf` only; any other field is ignored. `:id` must be a UUID (else 404). Loads the target from the database; missing → 404. Own account → 403. Educator and target not a resident → 403 with `access.denied { method, route }` and the target ID. Otherwise, in one transaction, `issueTemporaryPassword` and `password.reset { targetRole }`. Success page shows the temporary password once. |

The target-role check lives in one function, `canResetPassword(actor: Role, actorId: string, target: { id: string; role: Role }): boolean`, in `src/accounts/routes.ts`, and is unit-tested on its own as well as through HTTP.

### 13. Auth routes (group 4)

| Method and path | Access | Behaviour |
|---|---|---|
| `GET /login` | public | Login form; sets the pre-login CSRF cookie. Logged-in users are redirected to `/`. |
| `POST /login` | public | Section 10. |
| `POST /logout` | all roles | Deletes the session, clears the cookie, records `logout`, 303 to `/login`. |
| `GET /password` | all roles | Form; shows the current-password field unless a change is forced. |
| `POST /password` | all roles | Section 11; records `password.changed`; on success clears the temporary password columns, rotates the session and ends all others. |
| `GET /static/app.css` | public | Serves `src/public/app.css` (group 1). |

### 14. First-administrator command (group 6)

`npm run create-admin -- <username>` runs `src/cli/create-admin.ts`:

1. Refuse with exit code 1 if `process.stdout.isTTY` is not `true`, before connecting to the database.
2. Refuse with exit code 2 unless there is exactly one argument and it is a valid username after normalizing.
3. Read only `DATABASE_URL`. Open a transaction, take `pg_advisory_xact_lock(4711)` (a fixed number named `BOOTSTRAP_LOCK_ID` in the file), and if `anyAdministratorExists` refuse with exit code 1.
4. `createAccount({ username, role: 'administrator' })` and `recordAudit({ action: 'account.bootstrapped', actorLabel: 'cli:create-admin', targetUserId })`, then commit.
5. Only after the commit, write the German message and the password to stdout. Nothing else is printed, and errors show a German message and at most a PostgreSQL error code, never the connection string or a stack trace.

The testable core is `bootstrapAdministrator(pool, username): Promise<{ ok: true; temporaryPassword: string } | { ok: false; reason: 'administrator_exists' | 'invalid_username' }>`, exported from the same file; the TTY check and printing are a thin wrapper that runs only when the file is the entry point (`import.meta.main`).

Recovery when the first administrator's temporary password expired unused (proposal, "Needed from the owner" 3): an operator with database access runs `DELETE FROM users WHERE role = 'administrator' AND must_change_password AND temp_password_used_at IS NULL;` and then the command again. The README documents this. The audit entries remain.

### 15. Logging

Fastify's logger writes JSON to stdout (`logStream` in tests). Serializers keep only `method`, the route pattern (`request.routeOptions.url`) and `statusCode`, so no query string, headers, cookies or body are logged. The error handler logs the error's name and message only for unexpected errors, never request data, and answers with the generic German error page (status 500) without a stack trace. Validation errors answer 400 with the form and a German message, not Fastify's default JSON. Usernames are never logged; audit entries use IDs.

### 16. Security headers

Set in an `onSend` hook on every response:

```
Content-Security-Policy: default-src 'none'; style-src 'self'; img-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'
X-Content-Type-Options: nosniff
Referrer-Policy: no-referrer
Cache-Control: no-store      (every HTML response; the CSS may be cached)
Strict-Transport-Security: max-age=31536000   (only when COOKIE_SECURE)
```

### 17. Templates and translations

- `src/views/layout.eta` with `<html lang="de">`; pages use Eta's layout feature. Output uses `<%= %>`, which escapes. Raw output `<%~ %>` is allowed only for `<%~ it.body %>` in the layout and `<%~ include(...) %>`; a test fails on any other use.
- `render(reply, view, data)` passes `t`, `csrfToken` and `user` to every template.
- `src/i18n/index.ts` loads every `src/i18n/de/*.json` at start. A key is `<file>.<path>`, for example `auth.login.title` from `auth.json`. `t(key, params)` replaces `{name}` placeholders and throws `Error('Missing translation: <key>')` for unknown keys.
- Keys are written as single-quoted literals, `t('auth.login.title')`, so a test can find every used key with the regular expression `\bt\('([a-z0-9_.-]+)'\)`. It fails on missing and on unused keys. Messages of `PasswordProblem` and similar codes map to keys through literal lookup tables, so they are found too.

### 18. Tests

- `node:test` and `node:assert/strict` only. HTTP tests use `app.inject()` against a real database.
- `test/helpers/db.ts`: `createTestDatabase()` connects with `DATABASE_URL`, creates a schema `t_<random hex>`, returns a pool whose connections use that schema (`options: '-c search_path=t_...'`), runs `migrate`, and on `close()` drops the schema. Test files can run in parallel. If `DATABASE_URL` is not set it throws "DATABASE_URL is required for database tests", so missing CI setup fails loudly instead of skipping.
- `test/helpers/app.ts` (group 4): `buildTestApp()` returns the app, its pool and the captured log lines; `createUser(pool, { username, role, password })` creates an account with a known, already-changed password; `login(app, username, password)` performs the CSRF handshake and returns cookies and the session's CSRF token.
- Group 1's tests do not need a database.

## Risks / Trade-offs

Security and privacy risks for accounts, permissions and personal data, with how each is handled and tested:

| Risk | Handling | Test (group) |
|---|---|---|
| A role check is forgotten on a new route. | Every route must declare `access`; the app refuses to start otherwise; checks run in one global hook. | Undeclared route makes `buildApp` throw (1); every protected route is called with each wrong role and with no session (4, 5). |
| An educator resets an educator's or administrator's password and takes over the account. | Target loaded from the database and checked in `canResetPassword`; browser fields ignored. | Educator → educator and educator → administrator give 403, and the target's hash, temporary-password columns and sessions are unchanged; forged `role` field ignored (5). |
| A resident acts on another resident. | Residents have no route that takes another account's ID; account routes refuse residents. | Resident → reset of another resident and resident → account list give 403 (5). |
| Session fixation or stolen session identifiers. | New random identifier on every login and password change; only hashes stored; HttpOnly, SameSite=Strict, Secure; idle and absolute timeouts. | Planted cookie unusable after login; idle and absolute expiry by moving timestamps in the database; logout ends the session (4). |
| A reset leaves an attacker logged in. | `issueTemporaryPassword` deletes all sessions of the user in the same transaction. | Two sessions of a resident both stop working after a reset (5). |
| Temporary password reused, guessed or used late. | ~89 bits; one-time use by an atomic update; 24 h expiry; forced-change session limited to one form and 15 minutes. | Second use fails; expired fails; any other route is blocked until the change (4). |
| Password guessing. | 10 failures per username and 100 per IP in 15 minutes; Argon2id. | 11th attempt with the right password gets 429; works again after the window (4). |
| Attackers lock out an educator by failing logins on their username (the per-username limit is a denial-of-service lever, and residents share the facility's IP). | Short 15-minute window; every refusal is audited, so it can be investigated. An administrator unlock waits for stage 4. | Covered by the limit tests; the trade-off is accepted for stage 1. |
| Username enumeration. | One message and status for all failures; dummy hash for unknown users. | Same status and body for unknown user and wrong password (4). |
| CSRF. | Session-bound token, pre-login cookie token, Origin check, SameSite=Strict. | POST without token, with another session's token, and with a foreign Origin gives 403 and changes nothing, including login (4). |
| XSS. | No scripts allowed by CSP; Eta escapes by default; raw output limited and tested. | A username like `<script>` cannot be created (pattern), and a template test renders hostile strings escaped (1). |
| SQL injection. | Parameterized queries only. | Review; validation tests send quotes and SQL fragments in usernames (3, 5). |
| Secrets or personal data in logs. | Logger serializers; no console; error handler without request data. | After login, reset, account creation and a forced 500 error, the captured log contains no username, password, temporary password, cookie or token (5); the command's audit entry and app log contain no password (6). |
| The first-administrator command used as a back door, or its output captured by automation. | Refuses if any administrator exists; advisory lock against races; refuses without a terminal; prints only after commit. | Second run refused; two concurrent calls create one administrator; piped stdout refused with no account created (6). |
| Audit entries changed or deleted. | Trigger rejects UPDATE, DELETE and TRUNCATE; no foreign keys from the audit table. | Each statement raises an error; deleting a user leaves its entries (2). |
| Audit log holds more personal data than needed. | Only IDs, a fixed action list and small details; no IP or typed username. | Entries after a failed login with an unknown username contain no username (4). Scope and retention go to the data protection officer. |
| Failed-login counters keep IP addresses. | Stored only as SHA-256 hashes and deleted after 15 minutes. An unsalted hash of an IPv4 address can be reversed by trying all addresses, so this is pseudonymisation, not anonymisation. | Rows older than 15 minutes are removed on the next login attempt (4). |
| The database owner can disable the audit trigger. | Accepted for staging; stage 5 runs the app with a role that does not own the tables. | — |
| Node's type stripping or a dependency changes behaviour. | Node version pinned by `.nvmrc`; lockfile; `npm run check` in CI. | — |

## Migration Plan

New project, nothing to migrate. To run it on a fresh database: set the variables from `.env.example`, `npm ci`, `npm run migrate`, `npm run create-admin -- <username>` by hand in a terminal, `npm start`. Rolling back means dropping the database; there is no real data before stage 5.

## Open Questions

- The exact versions of the dependencies, decided when group 1 installs them.
