# Tasks

Each group is one issue and one pull request. Read `proposal.md`, `design.md` and `specs/` first. Section numbers refer to `design.md`. No group adds a dependency, retries a test, or removes or weakens an assertion. No group changes `.github/`.

## 1. Time limits and the reporter

Agent: claude
Depends on: none

- [ ] 1.1 Add `test/support/reporter.ts` with `createReporterState` and the default reporter (design section 2); verify by unit tests in `test/unit/test-reporter.test.ts` that feed it event sequences: a failed subtest prints its file, full test name, error line and the file's last 30 stderr lines (and not the 31st); a file-level failure for a process that exited with code 1 prints "ended without reporting all tests" with the code; after `idleLimitMs` without events `onTick` prints every running file with its current test or "all tests reported, but the process has not exited" and calls `exit(1)` once; and any event resets the idle time
- [ ] 1.2 Change the `test` script in `package.json` as in section 1; verify by a test that runs `node --test` with the reporter and `TEST_IDLE_LIMIT_MS=2000` on three fixture files in `test/fixtures/` (named `*.fixture.ts`, so the main glob doesn't pick them up): one that calls `process.exit(1)` after writing to stderr, one that keeps a server listening after its test, and one whose test never settles with `--test-timeout=1000`; the output names each file, the exit code, the "has not exited" line and the timed-out test, and the run exits non-zero within 30 seconds
- [ ] 1.3 Add `BROWSER_LIMITS`, the launch limit and `openPage` to `test/helpers/browser.ts` (section 3), and switch every test in `test/e2e/` to `openPage`; verify by a browser test that clicking a missing button fails in 15 to 20 seconds and that waiting for an address the page never reaches fails in 30 to 35 seconds, both run at the same time, and that `npm run check` passes
- [ ] 1.4 Read the durations of one CI run of `npm run check` (or a local run with the CI database) and record the five slowest tests in the handoff note; if one takes more than 40 seconds, raise `--test-timeout` as section 1 says
- [ ] 1.5 Add a README section "Wenn Tests hängen oder abstürzen" in German: where the reporter's blocks appear, what the stuck report means, how to find a leftover `node --test` process locally, and that tests are never retried; run `npm run check`

## 2. Cleanup, connections and ports

Agent: claude
Depends on: 1

- [ ] 2.1 Add `test/support/cleanup.ts` with `trackResource` (design section 4) and register test databases, test apps and browsers with it; verify by a test file under `test/fixtures/` run as a child process that opens a test database and a test app, never closes them, and still exits with its schema dropped and one `cleanup: closed …` line per resource on stderr
- [ ] 2.2 Add `application_name`, the pool sizes, the two-database limit and the time-limited `close()` to `test/helpers/db.ts` and `test/db/migrate-roles.test.ts` (section 4); verify by tests that a database whose app client is left inside an open transaction closes within 15 seconds with the schema dropped and the "ended … connections" line; that a third open test database throws; that `pg_stat_activity` shows the schema name as `application_name` for every pool; and that no other schema's connection is ended
- [ ] 2.3 Add `listen: true` and `origin` to `buildTestApp`, move every e2e test to it, and remove `freePort` (section 4); verify by a test that occupies the first chosen port (by stubbing the port choice to return a port it holds) and sees the app listen on another one, and that `npm run check` passes
- [ ] 2.4 Run the whole suite once with the new limits and fix any file that opens more than two test databases at once or needs a larger pool, with a comment saying why; verify `npm run check` passes and record the peak of `SELECT count(*) FROM pg_stat_activity` seen during a run in the handoff note

## 3. Causes of the three failures

Agent: claude
Depends on: 1, 2

- [ ] 3.1 Check every hypothesis in design section 5 and any log the owner added to the issue; for each confirmed cause, fix it in the test code or helpers (or in `src/` if it is a real bug there) with a test that fails without the fix; verify `npm run check` passes
- [ ] 3.2 Add the database test from section 5: 30 parallel logins against an app whose pool is limited to 2 all answer within the test's time limit, and the rate-limit rows match the attempts; verify it passes, and if it first hangs, fix the nested pool use it reveals
- [ ] 3.3 Add to the README section of 1.5 one line per hypothesis with "behoben", "ausgeschlossen, weil …" or "nicht erklärt", and say in the handoff note which of the three failures stay unexplained; keep `--test-concurrency=4` unless a confirmed cause requires less, in which case give the evidence; run `npm run check`

## Workflow follow-up

- Archive the change after all groups are merged and the owner has seen a few green CI runs.
