# Spec Delta

## ADDED Requirements

### Requirement: Administration and absence actions recorded
The server SHALL write an audit entry, in the same transaction as the action, for deactivating and reactivating an account, changing a role, changing a room, correcting a resident's names, and recording and cancelling an excused absence. A refused or unchanged action SHALL write no entry for that action.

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
