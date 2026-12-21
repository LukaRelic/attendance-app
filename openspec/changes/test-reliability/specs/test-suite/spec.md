# Spec Delta

## Purpose

Describes how the automated test suite runs, so that a failed or stuck run names its cause and a passing run can be trusted.

## ADDED Requirements

### Requirement: Time limit per test
Every test run by `npm test` SHALL have a time limit of 120 seconds. A test that exceeds it SHALL fail with its file and name in the output, and the run SHALL continue with the other tests.

#### Scenario: A test that never finishes
- **WHEN** a test waits on a promise that never settles
- **THEN** it fails after 120 seconds, the output names its file and test, and the other files still run

### Requirement: Browser steps have their own time limits
The browser helpers SHALL limit starting a browser to 60 seconds, a navigation to 30 seconds and every other wait to 15 seconds, each failing with a message that says which step timed out.

#### Scenario: An element that never appears
- **WHEN** a browser test clicks a button that isn't on the page
- **THEN** the test fails within 15 seconds with Playwright's timeout message naming the button

#### Scenario: The page never reaches the expected address
- **WHEN** a browser test waits for an address the page never reaches
- **THEN** the test fails within 30 seconds with Playwright's timeout message naming the expected address

### Requirement: Failures name their file and show its last stderr lines
For every failed test, the run SHALL print the file, the test name and the last 30 lines the file wrote to stderr, after the normal failure output.

#### Scenario: Failed assertion
- **WHEN** an assertion fails in `test/http/login.test.ts` after the server logged an error to stderr
- **THEN** the output names that file and test and shows the logged lines

### Requirement: A crashed file is reported
When a test file's process ends without reporting its tests, the run SHALL fail, name the file, give the exit code or signal, and print its last 30 stderr lines.

#### Scenario: File exits early
- **WHEN** a test file calls `process.exit(1)` before its tests have reported
- **THEN** the run fails, and the output names the file, the exit code 1 and its last stderr lines

### Requirement: A stuck run ends with a report
When no test has started, passed or failed and no file has written output for 5 minutes, the run SHALL print every file still running, the test it is in and its last 30 stderr lines, and SHALL end with exit code 1.

#### Scenario: A file stays open after its tests
- **WHEN** a test file finishes its tests but keeps a connection open, so its process never exits
- **THEN** after 5 minutes without progress the run names that file, says that its tests had finished, and exits with code 1

### Requirement: Test resources always closed
Every database pool, server and browser opened through the test helpers SHALL be closed when its file ends, also after a failed test. Closing a test database SHALL take at most 15 seconds, ending its remaining server connections if needed.

#### Scenario: Test fails while holding a connection
- **WHEN** a test fails while a pool client it checked out is still inside an open transaction
- **THEN** the file still ends within 15 seconds of its last test, its schema is dropped, and the output says which pool had to be ended

### Requirement: No automatic retries
`npm test` SHALL run each test once. A failed test SHALL fail the run, and no test SHALL be retried, skipped or weakened to make a run pass.

#### Scenario: Failed test
- **WHEN** a test fails once
- **THEN** the run exits with a non-zero code and the test is not run again
