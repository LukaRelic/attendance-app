# Spec Delta

## RENAMED Requirements

- FROM: `### Requirement: Four fixed database roles`
- TO: `### Requirement: Five fixed database roles`

## MODIFIED Requirements

### Requirement: Five fixed database roles
The application SHALL use five database roles with fixed names: `attendance_owner` owns the schema and runs migrations, `attendance_app` is used by the web application and its commands, `attendance_retention` is used by the retention and restore commands, `attendance_backup` is used by the backup jobs, and `attendance_purger` can't log in and owns the functions that delete. None of them SHALL be a superuser or have `CREATEROLE`.

#### Scenario: Roles after set-up
- **WHEN** the role-creation command has run
- **THEN** the five roles exist, `attendance_purger` can't log in, and none of them is a superuser or may create roles

### Requirement: Role-creation command
`npm run db:roles` SHALL create the missing roles with an administrator connection given on the command line or in `ADMIN_DATABASE_URL`, give the login roles a random password and print each new password once. It SHALL leave existing roles unchanged and say so. It SHALL never write the administrator connection URL to any output.

#### Scenario: First run
- **WHEN** the command runs against a database without the roles
- **THEN** it creates the five roles and prints one password each for `attendance_owner`, `attendance_app`, `attendance_retention` and `attendance_backup`

#### Scenario: Second run
- **WHEN** the command runs again
- **THEN** it creates nothing, prints no password and reports that the roles exist

#### Scenario: Connection from the environment
- **WHEN** the command runs without an argument and with `ADMIN_DATABASE_URL` set
- **THEN** it uses that connection and never prints it

### Requirement: No superuser needed for the set-up
The role-creation command SHALL work for a database administrator who owns the database and has `CREATEROLE` and the right to grant `pg_read_all_data` (`ADMIN OPTION`), without superuser rights. It SHALL leave that administrator without the owner role's rights.

#### Scenario: Administrator without superuser rights
- **WHEN** the command runs as the owner of the database, who has `CREATEROLE` and may grant `pg_read_all_data` but is no superuser
- **THEN** the roles are created, `attendance_backup` is a member of `pg_read_all_data`, `attendance_owner` owns the `public` schema, and the administrator can't act as `attendance_owner` afterwards without granting it to themselves

#### Scenario: Administrator can't grant reading
- **WHEN** the administrator may not grant `pg_read_all_data`
- **THEN** the command creates no role, says which right is missing, and exits with code 1

### Requirement: Retention role only calls its functions
`attendance_retention` SHALL have no right on any table and SHALL be able to call only `retention_count`, `purge_expired`, `erase_expired_accounts` and `reerase_accounts`.

#### Scenario: Direct table access
- **WHEN** `attendance_retention` runs `SELECT`, `INSERT`, `UPDATE` or `DELETE` on any table
- **THEN** each statement fails with a permission error

#### Scenario: Other functions
- **WHEN** `attendance_retention` calls `erase_person`
- **THEN** the call fails with a permission error

## ADDED Requirements

### Requirement: Backup role only reads
`attendance_backup` SHALL be a member of `pg_read_all_data` and of no other role, have no table right of its own, own nothing, and be allowed to call none of the application's functions.

#### Scenario: Reading and writing
- **WHEN** `attendance_backup` selects from every table and then tries `INSERT`, `UPDATE`, `DELETE` and `TRUNCATE` on each
- **THEN** every select succeeds and every write fails with a permission error

### Requirement: Password rotation
`npm run db:roles -- --rotate <role>` SHALL set a new random password for one of `attendance_owner`, `attendance_app`, `attendance_retention` or `attendance_backup`, print it once, and leave every other role unchanged. It SHALL refuse `attendance_purger`, any other name, and a role that doesn't exist.

#### Scenario: Rotate the app password
- **WHEN** the command runs with `--rotate attendance_app`
- **THEN** the old app password no longer logs in, the printed one does, and no other role's password changed

#### Scenario: Purger
- **WHEN** the command runs with `--rotate attendance_purger`
- **THEN** it changes nothing and exits with code 1
