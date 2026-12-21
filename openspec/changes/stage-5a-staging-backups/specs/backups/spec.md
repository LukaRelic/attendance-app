# Spec Delta

## Purpose

Keeps encrypted, short-lived copies of the database outside the server, together with the list of erasures a restore must repeat.

## ADDED Requirements

### Requirement: Daily encrypted backup
Once a day, a job SHALL dump the database as `attendance_backup` with `pg_dump -Fc`, encrypt the dump with `age` to the configured public key, and upload it to the backup storage. The unencrypted dump SHALL never be written to disk or storage.

#### Scenario: Daily run
- **WHEN** the daily backup job runs
- **THEN** one new `.dump.age` object and its manifest are in the backup storage, and the job exits with code 0

### Requirement: Backup job can't change data
The backup and erasure-list jobs SHALL connect only as `attendance_backup`, which can read every table and can't write, delete, change the schema or call any application function.

#### Scenario: Write attempt
- **WHEN** `attendance_backup` runs `INSERT`, `UPDATE`, `DELETE` or `TRUNCATE` on any table, `CREATE TABLE`, or calls any of the application's functions
- **THEN** each statement fails with a permission error and nothing changes

### Requirement: Manifest next to each backup
Each backup SHALL have a manifest with the time, the last applied migration, the row count of every table, and the SHA-256 of the encrypted file. The counts SHALL come from the same snapshot as the dump. The manifest SHALL contain no row content.

#### Scenario: Manifest contents
- **WHEN** a backup is taken while the app keeps writing
- **THEN** its manifest's counts equal the counts in the restored dump, and it holds only table names, numbers, the migration name, the time and the checksum

### Requirement: Separate, write-protected storage
Backups SHALL go to Hetzner object storage in a different location and a separate project from the server, with object lock on every object until it expires. The server's storage key SHALL be unable to delete or overwrite a backup while it is locked.

#### Scenario: Delete with the server's key
- **WHEN** someone tries to delete a backup younger than its lock with the server's key
- **THEN** the storage refuses it

### Requirement: Backups expire within 14 days
Every backup, manifest and erasure list SHALL be deleted by the storage at most 14 days after it was written. Deleted or erased data SHALL therefore stay in backups for at most 14 days.

#### Scenario: Old backup
- **WHEN** a backup is 14 days old
- **THEN** it and its manifest are gone from the storage

### Requirement: Erasure list every 10 minutes
Every 10 minutes, a job running as `attendance_backup` SHALL upload, encrypted like a backup, the account IDs of all `account.erased` audit entries of the last 14 days, one UUID per line and nothing else.

#### Scenario: After an erasure
- **WHEN** an administrator erases an account and 10 minutes pass
- **THEN** the newest erasure list in the storage contains that account's ID and no name, username or other data

### Requirement: Weekly restore test on staging
Once a week, a job SHALL take a fresh backup, restore it into a throwaway database inside a container before encrypting it, compare the restored row counts and migration with the manifest, and then encrypt and upload it marked as verified. A mismatch SHALL fail the job.

#### Scenario: Matching restore
- **WHEN** the weekly job runs on a healthy staging server
- **THEN** the restored counts equal the manifest, the backup is uploaded with `"verified": true`, and the job exits with code 0

#### Scenario: Broken dump
- **WHEN** the restore of the dump fails or a count differs
- **THEN** the job exits with a non-zero code, names the table or step, and uploads nothing marked as verified

### Requirement: Job results recorded on the server
Each backup, erasure-list and restore-test run SHALL record its finishing time and exit code on the server, and the time of its last successful run, so monitoring can read them.

#### Scenario: Failed run
- **WHEN** the backup job fails
- **THEN** its status records the non-zero exit code, and its last-success time stays at the previous successful run
