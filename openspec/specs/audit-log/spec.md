# audit-log Specification

## Purpose

Keeps a tamper-resistant record of sensitive actions, such as account creation, password resets, logins and refused access, without storing passwords, tokens or more personal data than needed.

## Requirements

### Requirement: Sensitive actions recorded
The server SHALL write an audit entry, in the same database transaction as the action where there is one, for: the first-administrator command, account creation, password reset, password change, wrong current password when changing it, rate-limited password change, successful login, failed login, rate-limited login, logout and refused access.

#### Scenario: Reset recorded
- **WHEN** an educator resets a resident's password
- **THEN** an audit entry records the time, the action `password.reset`, the educator's account ID as actor and the resident's account ID as target

#### Scenario: Action fails, no entry claims success
- **WHEN** a password reset fails because the database write fails
- **THEN** no `password.reset` entry exists for it

### Requirement: Repeated refusals recorded once
Refused access and rate-limited attempts SHALL be recorded at most once per 15 minutes for the same action, actor, target and details, also when many arrive at the same moment, so repeated requests can't fill the log, which can't be cleaned up.

#### Scenario: Page refused 300 times
- **WHEN** a resident opens a page for staff 300 times within 15 minutes
- **THEN** each request gets 403 and there is one `access.denied` entry

### Requirement: First-administrator command recorded without the password
The first-administrator command SHALL record only that an administrator was created, which account it was and that the command did it.

#### Scenario: Bootstrap entry
- **WHEN** the command creates the first administrator
- **THEN** one audit entry has the action `account.bootstrapped`, no actor account, the actor label `cli:create-admin` and the new account's ID as target, and contains no password

#### Scenario: Recovery entry
- **WHEN** the recovery command gives an administrator a new temporary password
- **THEN** one audit entry has the action `password.reset`, no actor account, the actor label `cli:recover-admin` and that account's ID as target, and contains no password

### Requirement: Entry contents
An entry SHALL contain only a time, an action from a fixed list, the actor's account ID or a fixed actor label, the target's account ID where there is one, and a small set of non-personal details such as the target's role or the refused route.

#### Scenario: No secrets or typed input
- **WHEN** any audited action happens, including a failed login with an unknown username
- **THEN** its entry contains no password, temporary password, session identifier, CSRF token, IP address or typed username

#### Scenario: Unknown action refused
- **WHEN** code tries to write an entry with an action not in the fixed list
- **THEN** the write fails

### Requirement: Append-only
Audit entries SHALL NOT be changed or deleted by the application. The database SHALL reject updates, deletes and truncation of the audit table.

#### Scenario: Update rejected
- **WHEN** an SQL UPDATE, DELETE or TRUNCATE is run on the audit table with the application's database connection
- **THEN** the database raises an error and the entry is unchanged

### Requirement: Entries survive account removal
Audit entries SHALL keep the account IDs they refer to even if an account is later removed, so removing an account never removes or changes audit entries.

#### Scenario: Account row removed
- **WHEN** an account row is deleted directly in the database
- **THEN** its audit entries still exist with the same account IDs
