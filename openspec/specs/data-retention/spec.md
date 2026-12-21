# data-retention Specification

## Purpose

Keeps each kind of personal data only for a stored retention period: pages hide rows past their period, and a command started by hand deletes them.

## Requirements

### Requirement: One stored period per kind of data
The database SHALL hold one retention period in whole days for each of eight kinds: marks, corrections, self-reports, excused absences, audit entries, deactivated resident accounts, deactivated staff accounts and login traces (sessions, login failures and known devices). Each period SHALL be marked `placeholder` or `approved`. Only migrations SHALL write periods. The code SHALL contain no default period.

#### Scenario: After migration
- **WHEN** the migrations have run
- **THEN** each of the eight kinds has one period marked `placeholder`

#### Scenario: Application changes a period
- **WHEN** `attendance_app` tries to insert, update or delete a period
- **THEN** the database refuses it

### Requirement: Invalid periods refused
The retention functions SHALL refuse to work, and change nothing, when a kind's period is missing, zero or negative, or when it is a placeholder and placeholders aren't allowed. Placeholders SHALL be allowed only when `RETENTION_ALLOW_PLACEHOLDER` is `true`, which is meant for tests and staging. Unset, the variable SHALL mean `false`.

#### Scenario: Missing, zero or negative period
- **WHEN** the reports period is missing, 0 or -5 and the retention command runs
- **THEN** it stops with a non-zero exit code at that kind and that kind's data is unchanged

#### Scenario: Placeholder in production mode
- **WHEN** the periods are placeholders and the command runs without `RETENTION_ALLOW_PLACEHOLDER`
- **THEN** it deletes nothing and exits with a non-zero code and a message that the periods are placeholders

#### Scenario: Placeholder allowed
- **WHEN** the same command runs with `RETENTION_ALLOW_PLACEHOLDER=true`
- **THEN** it deletes what is older than the placeholder periods

### Requirement: Cut-offs from the open check date
Cut-offs SHALL be computed in the database in `Europe/Vienna` from the open check date at the time of the run. With a period of N days, a mark or correction SHALL be kept while its check date is on or after the open check date minus N days, and an excused absence while its last date is. Reports, audit entries, deactivations and login traces SHALL be kept while their time is on or after 06:00 Vienna time on that date. The command SHALL accept no cut-off from outside.

#### Scenario: Check date boundary
- **WHEN** the marks period is 30 days and the job runs during the check for 14 March 2027
- **THEN** marks for 12 February are kept and marks for 11 February are deleted

#### Scenario: 06:00 boundary
- **WHEN** the reports period is 30 days and the job runs during the check for 14 March 2027
- **THEN** a report at 05:59:59 on 12 February is deleted and one at 06:00:00 is kept

#### Scenario: Clock-change nights
- **WHEN** the cut-off date is 28 March 2027 or 31 October 2027
- **THEN** the time cut-off is 06:00 Vienna time on that date, 04:00 UTC in March and 05:00 UTC in October

### Requirement: Retention command started by hand
`npm run retention` SHALL delete, for each kind in a fixed order, the rows past their period, each kind in its own transaction that also writes one `retention.purged` entry with the actor label `cli:retention` and only the kind, the cut-off and the count. It SHALL print the kind, cut-off and count and no personal data.

#### Scenario: Normal run
- **WHEN** approved periods are set and the command runs
- **THEN** it deletes exactly the rows older than each period, keeps every other row, writes one `retention.purged` entry per kind and exits with code 0

### Requirement: Dry run writes nothing
`npm run retention -- --dry-run` SHALL print the count of rows each kind would delete and SHALL change nothing, including the audit log.

#### Scenario: Dry run
- **WHEN** the dry run runs with expired rows present
- **THEN** it prints the counts, and every row and the audit log are unchanged

### Requirement: One run at a time
A run SHALL take a lock for the whole run. A second run while the lock is held SHALL exit with an error and a non-zero code and change nothing.

#### Scenario: Two runs at the same moment
- **WHEN** two retention runs start at the same moment
- **THEN** one completes and the other exits with an error without deleting anything

### Requirement: A failing kind leaves its data untouched
When deleting one kind fails, that kind's transaction SHALL be rolled back completely, including its audit entry, and the run SHALL stop with a non-zero exit code without starting the later kinds. Kinds completed before it SHALL stay done, and the command SHALL still print them and say that they are already deleted, or that nothing was deleted.

#### Scenario: Failure part-way
- **WHEN** deleting expired reports fails after some rows were deleted
- **THEN** every report is still there, no `retention.purged` entry for reports exists, the later kinds are untouched and the exit code is non-zero

#### Scenario: Output of a stopped run
- **WHEN** marks were deleted and the run then stops at another kind
- **THEN** the output lists the marks with their count, names the failed kind and says that the listed deletions have already happened

### Requirement: Expired accounts erased like a manual erasure
The run SHALL erase deactivated resident accounts whose deactivation is older than their period, and deactivated staff accounts likewise, with the same rules and the same result as a manual erasure, writing `account.erased` with the actor label `cli:retention`.

#### Scenario: Old deactivated resident
- **WHEN** a resident account was deactivated before the cut-off of deactivated resident accounts
- **THEN** the run erases it exactly as an administrator's erasure would, and a resident deactivated after the cut-off is kept

#### Scenario: Reactivated account
- **WHEN** a resident deactivated long ago was reactivated before the run
- **THEN** the run doesn't erase them

### Requirement: Pages hide rows past their period
The history pages, the residents' page and the self-reports on the check pages SHALL show only marks, corrections, excused absences and reports inside their kind's period at the time of the request, also before the retention command has run. A kind whose period is missing or not positive SHALL show no rows there. The export is not a page and follows its own rule.

#### Scenario: Expired report before the job runs
- **WHEN** a report is older than the reports period and the job hasn't run
- **THEN** it is still stored, but neither the residents' page nor the room page nor the overview shows it

#### Scenario: Missing period
- **WHEN** the reports period row is missing
- **THEN** the residents' page shows "Noch keine Meldung" and no report in the list
