# Spec Delta

## MODIFIED Requirements

### Requirement: Sensitive actions recorded
The server SHALL write an audit entry, in the same database transaction as the action where there is one, for: the first-administrator command, account creation, password reset, password change, wrong current password when changing it, rate-limited password change, successful login, failed login, rate-limited login, logout, refused access, room creation, resident creation, moving a resident to another room and correcting an attendance mark.

#### Scenario: Reset recorded
- **WHEN** an educator resets a resident's password
- **THEN** an audit entry records the time, the action `password.reset`, the educator's account ID as actor and the resident's account ID as target

#### Scenario: Action fails, no entry claims success
- **WHEN** a password reset fails because the database write fails
- **THEN** no `password.reset` entry exists for it

#### Scenario: Room move recorded
- **WHEN** an administrator moves a resident to another room
- **THEN** an audit entry records the time, the action `resident.moved`, the administrator's account ID as actor, the resident's account ID as target, and the resident ID and both room IDs in its details

#### Scenario: Resident creation recorded
- **WHEN** an administrator creates a resident
- **THEN** the same transaction writes `account.created` with the role resident and `resident.created` with the resident ID and room ID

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
