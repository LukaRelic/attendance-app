# Design

## Context

See `proposal.md` for why. `npm test` runs `node --test --test-concurrency=4 "test/**/*.test.ts"` on Node 24 (`.nvmrc`). Each file runs in its own process, four at a time. The CI job (`.github/workflows/ci.yml`) has a 15-minute limit and uses one PostgreSQL 17 container with the default `max_connections` of 100.

What the test helpers do today:
- `test/helpers/db.ts` `createTestDatabase()` makes a schema `t_<16 hex>` and four pools with `pg`'s default of up to 10 connections each: an admin pool, `pool` (`attendance_app`), `retentionPool` and `superPool`. A file that builds several apps at once multiplies that. `close()` calls `pool.end()` on each, which waits until every checked-out client is released, and then drops the schema.
- `test/helpers/app.ts` `buildTestApp()` builds the Fastify app on such a database. Tests register `t.after(() => testApp.close())` themselves, some only after other awaits.
- `test/helpers/browser.ts` has `launchBrowser()` (installed Chrome, else Edge, no time limit) and `freePort()`, which opens a port, closes it and returns its number. The e2e tests then build the app with that port in `PUBLIC_ORIGIN` and listen on it. Another file can take the port in between.
- Several tests start CLI commands with `spawnSync` and the superuser connection string with `-c role=…`.

Nobody has the logs of the three failures in this plan (see "Needed from the owner"). Section 5 lists what the code makes likely.

## Goals / Non-Goals

**Goals:**
- Every failure, time-out, crash and hang in `npm test` names its file and test and shows the file's last stderr lines.
- No failure can make the run wait until the CI job is killed.
- Parallel files share as little as possible: connections, ports and cluster-wide objects.

**Non-Goals:**
- No retries, no skipped tests, no lower concurrency without proof (proposal).
- No change to what any existing test asserts.

## Decisions

### 1. The `test` script (group 1)

```json
"test": "node --test --test-concurrency=4 --test-timeout=120000 --test-reporter=spec --test-reporter-destination=stdout --test-reporter=./test/support/reporter.ts --test-reporter-destination=stderr \"test/**/*.test.ts\""
```

- 120 seconds per test. A test here is anything `node:test` times: a top-level `test()` or a `t.test()` subtest. The slowest healthy tests are the browser tests. Group 1 reads the durations from a CI run's `spec` output and records the five slowest in its handoff note. If any healthy test takes more than 40 seconds, it raises the limit to at least three times that test's duration and says so. It doesn't lower the limit below 120 seconds.
- `spec` keeps today's output on stdout. The new reporter writes only to stderr, so its report comes after the normal output in CI's log.
- Rejected: `--test-force-exit`. It would hide a file that keeps a handle open. Rejected: a custom runner script calling `run()`. The issue asks for `--test-timeout`, and the script keeps working with plain `node --test` options.

### 2. The reporter: `test/support/reporter.ts` (group 1)

A Node custom reporter (an async generator over the runner's events). The testable core is separate from the timer and from `process`:

```ts
export interface ReporterOptions {
  /** Milliseconds without any event before the run counts as stuck. */
  idleLimitMs: number;          // 300_000, or TEST_IDLE_LIMIT_MS for the reporter's own test
  stderrLines: number;          // 30
  now: () => number;
  write: (text: string) => void;
  exit: (code: number) => void;
}
export function createReporterState(options: ReporterOptions): {
  /** Feeds one runner event ({ type, data }). Returns the text to print, if any. */
  onEvent(event: { type: string; data: Record<string, unknown> }): string;
  /** Called every 10 s; prints the stuck report and calls exit(1) after idleLimitMs without events. */
  onTick(): void;
  /** Printed after the run: one block per failed test or file. */
  summary(): string;
};
export default async function* reporter(source: AsyncIterable<{ type: string; data: Record<string, unknown> }>): AsyncGenerator<string>;
```

- Per file (key `data.file`): a ring buffer of the last 30 stderr lines from `test:stderr`, the stack of running tests from `test:start` and `test:pass`/`test:fail` (by `nesting`), whether its top-level tests have all reported, and whether the file has ended (its per-file `test:summary`, or the file-level `test:fail` Node emits when a process exits with an error).
- A failure block, printed in `summary()`:
  ```
  ✖ test/http/login.test.ts › rate limits on failed logins › the 11th attempt gets 429 …
    error: <first line of the error message>
    last stderr lines of test/http/login.test.ts:
      | …
  ```
  A file whose process ended without a result for some of its tests gets `✖ <file> ended without reporting all tests (exit code N | signal S)` and its stderr lines. Node puts the code or signal in the file-level failure's error message; the reporter prints that message.
- The stuck report, after `idleLimitMs` without any event of any type:
  ```
  No progress for 300 s. Still running:
    test/e2e/check.test.ts — in "educators do the check in a real browser › phone 390 × 844" since 18:04:11
      | last stderr lines …
    test/db/history.test.ts — all tests reported, but the process has not exited (open handle?)
  ```
  followed by `exit(1)`. The real `exit` is `process.exit`. The timer is `setInterval(…, 10_000).unref()`, so it never keeps a finished run alive.
- It never prints environment variables or connection strings. Stderr lines are printed as the file wrote them. The tests use invented data only, as before.
- Rejected: printing every file's stderr all the time. It would bury the failures in a run with 90 files.

### 3. Browser limits: `test/helpers/browser.ts` (group 1)

```ts
export const BROWSER_LIMITS = { launchMs: 60_000, navigationMs: 30_000, actionMs: 15_000 } as const;
/** As today (Chrome, else Edge), with timeout: launchMs for each attempt. */
export function launchBrowser(): Promise<Browser>;
/** A new context with the given options and the two default timeouts set. */
export function openPage(browser: Browser, options?: BrowserContextOptions): Promise<{ context: BrowserContext; page: Page }>;
```

`openPage` calls `context.setDefaultNavigationTimeout(navigationMs)` and `context.setDefaultTimeout(actionMs)`. Every e2e test opens its pages through `openPage` instead of `browser.newPage()` or `browser.newContext()`. Values stay at Playwright's own defaults or below, so no test gets slower to fail. Explicit `timeout` options in a test stay as they are.

### 4. Cleanup, connections and ports (group 2)

**Safety net, `test/support/cleanup.ts`:**

```ts
/** Registers a resource; returns the function that removes it again after a normal close. */
export function trackResource(label: string, close: () => Promise<void>): () => void;
```

On first import it registers one file-level `after()` from `node:test`. That hook closes every resource still registered, in reverse order, each with a 20-second limit, and writes `cleanup: closed <label> after the tests` to stderr for each. `label` is a fixed word plus the test schema name, for example `test database t_3fa9…` or `browser`. No data. `createTestDatabase`, `buildTestApp` and `launchBrowser` register what they open, and their own `close()` unregisters it. A test that forgets `t.after` is therefore still cleaned up, and the line shows it.

**Closing a database with a limit (`test/helpers/db.ts`):**
- Every pool of a test database gets `application_name` set to its schema name. The connection strings for child processes carry it too (`application_name` query parameter).
- `close()` waits up to 10 seconds for `pool.end()` of all pools. If they haven't ended, it opens a fresh superuser connection, runs `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name = $1 AND pid <> pg_backend_pid()`, writes `cleanup: ended <n> connections of <schema> that were still in use` to stderr, waits up to 5 more seconds, drops the schema and returns. The 15 seconds in the spec are these two waits.
- Pool sizes (`max`): `pool` (app) 5, `superPool` 2, `retentionPool` 2, the admin pool 1. That is 10 connections per test database.
- At most two test databases may be open at once in one file (`test/db/database-roles.test.ts` opens two with `Promise.all`). The helper counts them per process and throws `Error('More than 2 test databases open at once in this file')` for a third. Four files then use at most 4 × 2 × 10 = 80 connections, leaving 20 for child processes and the cleanup connection. Group 2 runs the suite once with the counter and closes earlier databases in any file that trips it.
- `createTestDatabase(options?: { appPoolMax?: number; superPoolMax?: number })` lets a test that needs more parallel connections raise one pool to at most 10. It must say why in a comment, and the file may then open only one database at a time.
- `test/db/migrate-roles.test.ts` creates its own `Pool`; it gets the same `application_name` and `max: 2`, and is closed through `trackResource`.

**Ports:** `buildTestApp({ listen: true })` picks a port with today's method, builds the app with `PUBLIC_ORIGIN=http://127.0.0.1:<port>`, and listens. If `listen` fails with `EADDRINUSE`, it closes that app (keeping the database), picks another port and tries again, at most 5 times. That repeats a port choice, not a test. `TestApp` gains `origin: string` (only set with `listen: true`). The e2e tests use it, and `freePort` is removed from `browser.ts`.

### 5. Looking for the three causes (group 3)

Hypotheses from reading the code. Group 3 checks each, fixes what it confirms, and reports the rest:

| Failure | Hypothesis | How to check |
|---|---|---|
| Failed login test, hang | Up to 40 connections per test database (four pools of 10), two databases in some files, and four files at once can exceed PostgreSQL's 100, giving `53300 too many clients` | Fixed by section 4; check that no test pool is created outside the helpers |
| Hang | A failed test leaves a client checked out, so `pool.end()` waits forever | Fixed by section 4; regression test in group 2 |
| Hang, failed login | A request holds one pool client and waits for a second one from the same pool (for example a transaction that calls `recordAudit(pool, …)` inside it). Under many parallel requests every client waits | Read every route under `src/auth/` and `src/accounts/`, and every place that calls `pool.connect`, `withTransaction` or `pool.query` while a transaction client is held. Test: 30 parallel logins with the app pool limited to 2 must finish |
| Failed login test | The rate limit counts failures with the database's `now()`, while some tests move the app's clock; or `login_failures` rows from an earlier subtest still count | Read `test/http/login*.test.ts` and `test/e2e/login.test.ts` for ordering between subtests and clock use |
| Crash without a message | The process was killed (signal, likely memory) or exited through `process.exit` in a helper; or an `'error'` event on a `pg.Client` without a listener | The reporter now shows the exit code or signal. Search `test/` for `new Client(`, `process.exit` and listeners |
| Any | Port taken by another file between `freePort()` and `listen()` | Fixed by section 4 |
| Any | Cluster-wide objects shared by files: role creation (already serialised by an advisory lock), temporary databases in `test/cli/db-roles.test.ts`, advisory lock keys | Check each such object has a name or key unique to the file |

For each confirmed cause, a test that fails without the fix, if one can be written without retries or sleeps that depend on luck. Group 3 lists every hypothesis with "confirmed and fixed", "ruled out because …" or "not explained" in its handoff note and in the README section. If and only if a cause needs less concurrency, it changes `--test-concurrency` and gives the evidence.

## Risks / Trade-offs

- [The stuck report ends the main process but a stuck child process may stay alive on a developer's machine] → The README section says how to find it (`ps` for `node --test`). In CI the job ends it.
- [A 120-second limit could fail a healthy but slow test on a busy runner] → Group 1 measures the slowest tests and keeps the limit at least three times their duration.
- [Ending connections with `pg_terminate_backend` could hit another file's connections] → It matches only the file's own random schema name in `application_name`.
- [Smaller pools could hide a concurrency bug that only shows with 10 connections] → The concurrency tests still send many requests at once, and group 3 adds the test with an app pool of 2, which is stricter.
- [The reporter could print personal data from stderr] → Tests use invented data only (CLAUDE.md), and the application's logs exclude names and secrets already (spec `authentication`, "No secrets in logs or error pages").
- [Not finding a cause] → Allowed. The handoff note says so, and the reporter makes the next occurrence explain itself.

No accounts, permissions or personal data are touched by this plan.

## Migration Plan

Nothing to deploy. After group 1, every CI run uses the new script and reporter. Rolling back means reverting the pull requests.

## Open Questions

None that change the specs, the approach or the task breakdown.
