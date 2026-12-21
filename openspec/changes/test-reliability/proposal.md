# Proposal

## Why

CI failed three times for no lasting reason: a login test failed once, one run hung until the job's 15-minute limit cut it off after 13 minutes, and one test file crashed without a message. Each time, the output didn't say which test or file was at fault. Every later stage relies on CI's verdict, so a red run has to point at its cause and a green run has to mean the suite really passed. The owner asked for this to be built before stage 5a (issue #83, task 1).

This plan covers no stage of `docs/requirements.md` directly. It supports the "Tests" section by making the existing tests dependable. Stages 5a and 5b have their own plans.

## What Changes

- **Time limits.** `npm test` gets a limit per test (`--test-timeout`, 120 seconds). The Playwright helpers get their own limits for browser start, navigation and waiting, so a stuck browser fails one test with a clear message instead of hanging the run.
- **A test reporter that names the culprit.** A small reporter in `test/support/`, next to Node's `spec` reporter, prints the file and test of every failure with the last 30 lines that file wrote to stderr. That includes a file whose process exits without reporting a result. When nothing has happened for 5 minutes, it names every file that is still running, with its current test and its last stderr lines, and ends the run with exit code 1.
- **Cleanup that can't hang.** Every pool, server and browser a test helper opens is closed when its file ends, even if a test failed or forgot to close it. Closing a test database has a time limit: connections still held by a failed test are ended on the server, so `pool.end()` can't wait forever.
- **Fewer shared resources between parallel files.** Each test pool gets a connection limit, so four files running together stay below PostgreSQL's default of 100 connections. Browser tests stop choosing a port that another file may take a moment later.
- **Causes of the three failures.** The builder looks for each cause in the test code and helpers, fixes what it finds, and says which failures stay unexplained.
- No automatic retries, no weakened or deleted tests, and `--test-concurrency=4` stays unless the investigation shows that concurrency is the cause.

### Left out (smallest version)

- Retrying failed tests, quarantining tests, or marking tests as flaky.
- Changing the CI workflow, its 15-minute job limit or the database container (`.github/` is the owner's).
- Measuring and speeding up slow tests beyond what the fixes need.
- A coverage report.
- Changes to application code, unless a cause found in group 3 is a real bug in it. Such a fix gets its own test.

## Capabilities

### New Capabilities

- `test-suite`: how `npm test` runs: time limits, what a failure or hang reports, cleanup between files, and the ban on automatic retries.

### Modified Capabilities

None. The application's behaviour doesn't change.

## Impact

- Changed: `package.json` (the `test` script), `test/helpers/db.ts`, `test/helpers/app.ts`, `test/helpers/browser.ts`, the five files in `test/e2e/` (port and page helpers), and other test files only where group 3 finds a cause.
- New: `test/support/reporter.ts`, `test/support/cleanup.ts` and their tests in `test/unit/`.
- `README.md`: a short section on reading a failed or hung run.
- No new dependency. No change in `.github/`, `src/` (unless group 3 finds a bug there) or `migrations/`.

## Needed from the owner

Nothing is required. One thing would help:

1. If the logs of the three failed CI runs still exist, paste the failing part (test name, error, last lines) into the issue of group 3, or link the runs. Agents may not be able to read old run logs, and the investigation is then based on the code alone.

Nothing here needs management or the data protection officer. The tests use only invented data, as before.
