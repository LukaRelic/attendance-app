# Spec Delta

## MODIFIED Requirements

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

## ADDED Requirements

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
