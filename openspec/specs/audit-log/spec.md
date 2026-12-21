# audit-log Specification

## Purpose

Keeps a tamper-resistant record of sensitive actions, such as account creation, password resets, logins and refused access, without storing passwords, tokens or more personal data than needed.

## Requirements

### Requirement: Sensitive actions recorded
The server SHALL write an audit entry, in the same database transaction as the action where there is one, for: the first-administrator command, account creation, password reset, password change, wrong current password when changing it, rate-limited password change, successful login, failed login, rate-limited login, logout, refused access, room creation, resident creation, moving a resident to another room and correcting an attendance mark.

#### Scenario: Reset recorded
- **WHEN** an administrator resets a resident's password
- **THEN** an audit entry records the time, the action `password.reset`, the administrator's account ID as actor and the resident's account ID as target

#### Scenario: Action fails, no entry claims success
- **WHEN** a password reset fails because the database write fails
- **THEN** no `password.reset` entry exists for it

#### Scenario: Room move recorded
- **WHEN** an administrator moves a resident to another room
- **THEN** an audit entry records the time, the action `resident.moved`, the administrator's account ID as actor, the resident's account ID as target, and the resident ID and both room IDs in its details

#### Scenario: Resident creation recorded
- **WHEN** an administrator creates a resident
- **THEN** the same transaction writes `account.created` with the role resident and `resident.created` with the resident ID and room ID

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
An entry SHALL contain only a time, an action from a fixed list, the actor's account ID or a fixed actor label, the target's account ID where there is one, and a small set of non-personal details such as the target's role, the refused route, internal IDs of residents and rooms, a check date, attendance states and a reason code. Names of people and rooms SHALL NOT be stored in entries.

#### Scenario: No secrets or typed input
- **WHEN** any audited action happens, including a failed login with an unknown username
- **THEN** its entry contains no password, temporary password, session identifier, CSRF token, IP address or typed username

#### Scenario: Unknown action refused
- **WHEN** code tries to write an entry with an action not in the fixed list
- **THEN** the write fails

#### Scenario: No names
- **WHEN** a room is created, a resident is created and moved, and a mark is corrected
- **THEN** none of the entries contains a first name, a family name or a room name

### Requirement: Append-only
Audit entries SHALL NOT be changed or deleted by the application. The database SHALL reject updates and truncation of the audit table, and SHALL reject deletes except by the retention function after the audit period has passed.

#### Scenario: Update rejected
- **WHEN** an SQL UPDATE, DELETE or TRUNCATE is run on the audit table with the application's database connection
- **THEN** the database raises an error and the entry is unchanged

#### Scenario: Deleted after the audit period
- **WHEN** the retention command runs with an audit period of 365 days
- **THEN** entries older than the cut-off are deleted, newer ones stay, and one `retention.purged` entry for the audit log is written after the deletion

### Requirement: Entries survive account removal
Audit entries SHALL keep the account IDs they refer to even if an account is later removed, so removing an account never removes or changes audit entries.

#### Scenario: Account row removed
- **WHEN** an account row is deleted directly in the database
- **THEN** its audit entries still exist with the same account IDs

### Requirement: First report after a password reset recorded
The first report a resident stores after their password was reset SHALL write one `presence.reported_after_reset` entry in the same transaction. The entry SHALL hold the resident's account ID as actor and target, and the resident ID and the resetting user's account ID in its details. Other reports SHALL NOT be audited.

#### Scenario: Reset, password change, report
- **WHEN** an administrator resets a resident's password, the resident logs in, changes the password and then stores three reports
- **THEN** exactly one `presence.reported_after_reset` entry exists for that reset, with the administrator's account ID in its details and no name or password

#### Scenario: No reset
- **WHEN** a resident whose password was never reset stores reports
- **THEN** no `presence.reported_after_reset` entry is written

#### Scenario: Repeat after reset stores nothing
- **WHEN** a resident's first request after a reset repeats their current state
- **THEN** nothing is stored and no entry is written, and the next stored report writes the entry

### Requirement: Rate-limited reports recorded
A report refused by the rate limit SHALL write a `presence.rate_limited` entry with the resident's account ID as actor and the resident ID in its details. It SHALL be recorded at most once per 15 minutes like other refusals.

#### Scenario: Many refused reports
- **WHEN** a resident over the limit sends 50 more state changes within 15 minutes
- **THEN** every one gets 429 and there is one `presence.rate_limited` entry

### Requirement: Administration and absence actions recorded
The server SHALL write an audit entry, in the same transaction as the action, for deactivating and reactivating an account, changing a role, changing a room, correcting a resident's names, and recording, cancelling and ending an excused absence. A refused or unchanged action SHALL write no entry for that action.

#### Scenario: Deactivation recorded
- **WHEN** an administrator deactivates or reactivates an account
- **THEN** an `account.deactivated` or `account.reactivated` entry records the administrator's account ID as actor, the account's ID as target and the account's role in its details

#### Scenario: Role change recorded
- **WHEN** an administrator changes an educator to administrator
- **THEN** an `account.role_changed` entry records the administrator as actor, the account as target, and `educator` and `administrator` in its details

#### Scenario: Room and name changes recorded
- **WHEN** an administrator changes a room and corrects a resident's names
- **THEN** a `room.updated` entry holds the room ID, and a `resident.renamed` entry holds the resident's account ID as target and the resident ID, and neither holds a name

#### Scenario: Failed change writes no entry
- **WHEN** a deactivation, role change, room change or name correction is refused
- **THEN** no entry for that action is written

### Requirement: History views recorded
Every view of a past check's history page SHALL write a `history.viewed` entry, as the attendance-history capability describes. It SHALL NOT be deduplicated like refusals.

#### Scenario: Repeated views
- **WHEN** an educator opens the same date's history three times within a minute
- **THEN** three `history.viewed` entries exist

### Requirement: Retention, export and erasure recorded
The server SHALL record `retention.purged` for each kind a retention run completes, `account.exported` for each export and `account.erased` for each erasure, in the same transaction as the action. The actor label `cli:retention` SHALL be allowed for entries written by the retention command. These entries SHALL hold only IDs, the role, the kind, the cut-off and a count.

#### Scenario: Retention entry
- **WHEN** a retention run deletes 12 expired reports
- **THEN** one `retention.purged` entry has no actor account, the actor label `cli:retention`, and only the kind `reports`, the cut-off and the count 12 in its details

#### Scenario: Export and erasure entries
- **WHEN** an administrator exports and then erases a deactivated resident
- **THEN** one `account.exported` and one `account.erased` entry hold the administrator's account ID as actor and the resident's account ID as target, and no name or username
