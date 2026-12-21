# database-roles Specification

## Purpose

Splits database access into four fixed roles with the least rights each one needs, so that the running application can't delete protected data or change the schema, and only dedicated functions can delete.

## Requirements

### Requirement: Four fixed database roles
The application SHALL use four database roles with fixed names: `attendance_owner` owns the schema and runs migrations, `attendance_app` is used by the web application and its commands, `attendance_retention` is used by the retention command, and `attendance_purger` can't log in and owns the functions that delete. None of them SHALL be a superuser or have `CREATEROLE`.

#### Scenario: Roles after set-up
- **WHEN** the role-creation command has run
- **THEN** the four roles exist, `attendance_purger` can't log in, and none of them is a superuser or may create roles

### Requirement: Application rights limited to the rights matrix
`attendance_app` SHALL have exactly the table rights of the rights matrix. It SHALL have no `DELETE` on `audit_log`, `presence_reports`, `attendance_corrections`, `excused_absences`, `attendance_marks`, `residents` or `users`, `UPDATE` on `excused_absences` only on the columns for cancelling and ending, no `TRUNCATE` anywhere, and no right to change the schema.

#### Scenario: Forbidden statements on protected tables
- **WHEN** `DELETE`, `UPDATE`, `TRUNCATE` or `ALTER TABLE … DISABLE TRIGGER` is run as `attendance_app` on each protected table
- **THEN** each statement fails and the rows are unchanged, except an `UPDATE` the matrix allows on `attendance_marks`, `residents`, `users` and the cancel and end columns of `excused_absences`

#### Scenario: Table missing from the matrix
- **WHEN** a migration adds a table that the rights matrix doesn't list
- **THEN** the rights test fails

#### Scenario: Rights differ from the matrix
- **WHEN** any role has a table right the matrix doesn't give it, or lacks one it gives
- **THEN** the rights test fails

### Requirement: Retention role only calls its functions
`attendance_retention` SHALL have no right on any table and SHALL be able to call only `retention_count`, `purge_expired` and `erase_expired_accounts`.

#### Scenario: Direct table access
- **WHEN** `attendance_retention` runs `SELECT`, `INSERT`, `UPDATE` or `DELETE` on any table
- **THEN** each statement fails with a permission error

#### Scenario: Other functions
- **WHEN** `attendance_retention` calls `erase_person`
- **THEN** the call fails with a permission error

### Requirement: Deletion only through the purger
Triggers SHALL reject `DELETE` on the seven protected tables unless the current database user is `attendance_purger`. They SHALL reject `TRUNCATE` for everyone. `UPDATE` on `audit_log`, `presence_reports` and `attendance_corrections` SHALL stay rejected, and on `excused_absences` only the existing cancel and end rule SHALL be allowed.

#### Scenario: Owner deletes a report
- **WHEN** `attendance_owner` runs `DELETE` on `presence_reports`
- **THEN** the trigger raises an error and the reports are unchanged

#### Scenario: Purger deletes
- **WHEN** a function owned by `attendance_purger` deletes an expired report
- **THEN** the report is deleted

### Requirement: Functions immune to the caller's search path
Every function that runs with the rights of `attendance_purger` SHALL use the schema it was created in, whatever search path the caller has set.

#### Scenario: Different search path
- **WHEN** a caller creates a table `presence_reports` in a schema of their own, puts that schema first in the search path and calls a retention function
- **THEN** the function works on the application's tables and doesn't touch the caller's table

### Requirement: Role-creation command
`npm run db:roles -- <admin connection URL>` SHALL create the missing roles with an administrator connection given on the command line, give the login roles a random password and print each new password once. It SHALL leave existing roles unchanged and say so. It SHALL never write the administrator connection URL to any output.

#### Scenario: First run
- **WHEN** the command runs against a database without the roles
- **THEN** it creates the four roles and prints one password each for `attendance_owner`, `attendance_app` and `attendance_retention`

#### Scenario: Second run
- **WHEN** the command runs again
- **THEN** it creates nothing, prints no password and reports that the roles exist

### Requirement: No superuser needed for the set-up
The role-creation command SHALL work for a database administrator who owns the database and has `CREATEROLE`, without superuser rights. It SHALL leave that administrator without the owner role's rights.

#### Scenario: Administrator without superuser rights
- **WHEN** the command runs as the owner of the database, who has `CREATEROLE` but is no superuser
- **THEN** the roles are created, `attendance_owner` owns the `public` schema, and the administrator can't act as `attendance_owner` afterwards without granting it to themselves

### Requirement: Migrations need the roles
Migrations SHALL stop before applying anything, with a clear error naming the missing roles and the role-creation command, when any of the four roles is missing or when they are not run as `attendance_owner`.

#### Scenario: Roles missing
- **WHEN** `npm run migrate` runs against a database without `attendance_purger`
- **THEN** it applies nothing, prints an error that names `attendance_purger` and `npm run db:roles`, and exits with a non-zero code

### Requirement: App refuses unsafe rights in production
In production the application SHALL refuse to start when its database user owns any table or has `DELETE` on any protected table, and SHALL say why without printing the connection URL.

#### Scenario: App started as owner
- **WHEN** the application starts in production with `DATABASE_URL` pointing to `attendance_owner`
- **THEN** it doesn't listen, logs that its database user owns tables, and exits with a non-zero code

#### Scenario: App started correctly
- **WHEN** the application starts in production as `attendance_app`
- **THEN** it starts normally
