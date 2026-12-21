# Spec Delta

## Purpose

Brings a backup back without bringing back what was erased or expired since, and proves in CI that this works.

## ADDED Requirements

### Requirement: Restore keeps ownership and rights
A backup SHALL be restored by the server administrator into a database where the role-creation command has already run, keeping the owner and rights of every object as they were in the dumped database.

#### Scenario: After a restore
- **WHEN** a backup is restored as described in the recovery guide
- **THEN** every table belongs to `attendance_owner`, the purger's functions belong to `attendance_purger`, and the rights match the rights matrix

### Requirement: Erasures re-applied after a restore
`npm run restore:finish -- <erasure list>` SHALL, as `attendance_retention`, erase every listed account that still exists and isn't erased, also when it is active again, using the same erasure as an administrator's, and record each with the actor label `cli:restore`. It SHALL refuse a list with any line that isn't a UUID, and change nothing then.

#### Scenario: Erased account back from a backup
- **WHEN** a resident erased after the backup is in the restored database and in the erasure list
- **THEN** the resident and all their data are gone again, and one `account.erased` entry with `cli:restore` exists for them

#### Scenario: Already erased or unknown
- **WHEN** the list holds an ID that doesn't exist or is already erased
- **THEN** that ID is skipped without an error

#### Scenario: Invalid list
- **WHEN** a line of the list is `lina.beispiel`
- **THEN** the command erases nothing and exits with code 1 without printing the line

### Requirement: Retention and rights check before the app starts
After re-applying erasures, `npm run restore:finish` SHALL run retention with the same placeholder rules as `npm run retention`, then compare the database's rights with the rights matrix, and exit with code 0 only if all three steps succeeded. The recovery guide SHALL start the app only after that.

#### Scenario: Rights differ
- **WHEN** a restored table gives `attendance_app` the right to delete
- **THEN** the command names the table and right and exits with code 1

### Requirement: Restore tested in CI
The test suite SHALL dump a test schema with `pg_dump -Fc`, erase an account afterwards, restore the dump into an empty database, run the erasure step with the erasure list, and compare row counts and the rights matrix with the expected ones. It SHALL use the tools in the container named by `PG_TOOLS_CONTAINER`, otherwise `pg_dump` and `pg_restore` from the `PATH`, and SHALL fail with a clear message, never skip, when neither is available.

#### Scenario: No tools
- **WHEN** `PG_TOOLS_CONTAINER` is unset and `pg_dump` isn't on the `PATH`
- **THEN** the test fails with a message naming `PG_TOOLS_CONTAINER` and `pg_dump`

#### Scenario: Restore with re-erasure
- **WHEN** the CI restore test runs
- **THEN** the restored database has the dumped row counts minus the erased resident's rows, no row of that resident, and rights equal to the rights matrix

### Requirement: Gap in the erasure list stated
The recovery guide SHALL say that erasures made in the last 10 minutes before a failure may be missing from the erasure list, and how to check the audit log of a surviving database for them.

#### Scenario: Reading the guide
- **WHEN** the owner follows the recovery guide
- **THEN** the guide states the 10-minute gap before the step that runs `restore:finish`
