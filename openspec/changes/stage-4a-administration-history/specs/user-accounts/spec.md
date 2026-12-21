# Spec Delta

## ADDED Requirements

### Requirement: Administrators deactivate and reactivate accounts
Only administrators SHALL deactivate or reactivate accounts, of any role, except their own. Deactivation SHALL end every session of the account at once and delete nothing. Reactivation SHALL let the account log in again with its existing password. Repeating either on an account already in that state SHALL change nothing.

#### Scenario: Educator deactivated
- **WHEN** an administrator deactivates an educator who is logged in on two devices
- **THEN** the account is marked deactivated, both sessions stop working, and the next request from either device is sent to the login page

#### Scenario: Resident deactivated
- **WHEN** an administrator deactivates a resident
- **THEN** the resident's record, marks, reports, corrections and excused absences all still exist

#### Scenario: Reactivated
- **WHEN** an administrator reactivates a deactivated educator
- **THEN** the educator can log in again with their previous password

#### Scenario: Own account
- **WHEN** an administrator sends a deactivation request for their own account
- **THEN** the server responds with 403 and nothing changes

#### Scenario: Already deactivated
- **WHEN** an administrator deactivates an account that is already deactivated
- **THEN** nothing changes and no audit entry is written

#### Scenario: Not an administrator
- **WHEN** an educator or a resident sends a deactivation or reactivation request
- **THEN** the server responds with 403 and nothing changes

### Requirement: Role changes only between educator and administrator
Only administrators SHALL change roles, and only from educator to administrator or back, for an active account other than their own. Resident accounts SHALL NOT change role, and no account SHALL become a resident. A role change SHALL end every session of the account.

#### Scenario: Educator promoted
- **WHEN** an administrator changes an educator logged in on one device to administrator
- **THEN** the account has the role administrator, its session stops working, and after logging in again it sees the account list

#### Scenario: Resident account
- **WHEN** an administrator tries to change a resident account to educator, or an educator account to resident
- **THEN** the server responds with 400 and the role is unchanged

#### Scenario: Own role
- **WHEN** an administrator sends a role change for their own account
- **THEN** the server responds with 403 and the role is unchanged

#### Scenario: Deactivated account
- **WHEN** an administrator changes the role of a deactivated account
- **THEN** the server responds with 409 and the role is unchanged

#### Scenario: Same role
- **WHEN** an administrator changes an educator's role to educator
- **THEN** nothing changes, the sessions stay, and no audit entry is written

### Requirement: Resident records keep resident accounts
The database SHALL refuse to change the role of an account that is linked to a resident record.

#### Scenario: Role change in the database
- **WHEN** code tries to set the role of a resident record's account to educator
- **THEN** the database refuses it and the role is unchanged

### Requirement: At least one active administrator
There SHALL always be at least one active administrator. A deactivation or role change that would leave none SHALL be refused with 409 and change nothing, also when two administrators act on each other at the same moment.

#### Scenario: Two administrators deactivate each other
- **WHEN** the only two active administrators each send a request to deactivate the other at the same moment
- **THEN** exactly one request succeeds, the other is refused, and one active administrator remains

#### Scenario: Two administrators demote each other
- **WHEN** the only two active administrators each send a request to change the other to educator at the same moment
- **THEN** exactly one request succeeds, the other is refused, and one active administrator remains

## MODIFIED Requirements

### Requirement: Minimal account data
An account SHALL store only a username, a role, a password hash, the state of a temporary password, creation and change times and, if deactivated, the time of deactivation. It SHALL NOT store an email address, a real name or a plain-text password.

#### Scenario: Account created with minimal data
- **WHEN** an administrator creates an account
- **THEN** the stored account contains a username, a role and an Argon2id hash, and no plain-text password

#### Scenario: Deactivation stores only the time
- **WHEN** an administrator deactivates an account
- **THEN** the account row gains the time of deactivation and no other personal data

### Requirement: Who may reset a password
Only administrators SHALL be able to reset passwords, for any active account other than their own. Educators and residents SHALL NOT reset any password. The server SHALL enforce this for every request. A reset of a deactivated account SHALL be refused with 409 and change nothing. This reverses the stage 1 decision that educators may reset residents' passwords.

#### Scenario: Educator resets a resident
- **WHEN** an educator sends a reset request for a resident's account
- **THEN** the server responds with 403, the resident's password, temporary password state and sessions are unchanged, and `access.denied` is recorded

#### Scenario: Educator tries to reset an educator
- **WHEN** an educator sends a reset request for another educator's account
- **THEN** the server responds with 403 and the target's password, temporary password state and sessions are unchanged

#### Scenario: Educator tries to reset an administrator
- **WHEN** an educator sends a reset request for an administrator's account
- **THEN** the server responds with 403 and the target's password, temporary password state and sessions are unchanged

#### Scenario: Resident tries to reset another resident
- **WHEN** a resident sends a reset request for another resident's account
- **THEN** the server responds with 403 and nothing changes

#### Scenario: Administrator resets an educator
- **WHEN** an administrator resets the password of a resident, an educator or another administrator
- **THEN** the reset succeeds and the response shows the new temporary password once

#### Scenario: Own account
- **WHEN** a user sends a reset request for their own account
- **THEN** the server refuses it with 403, because users change their own password instead

#### Scenario: Deactivated account
- **WHEN** an administrator sends a reset request for a deactivated account
- **THEN** the server responds with 409, the password is unchanged and no `password.reset` entry is written

### Requirement: Only administrators see the account list
The account list SHALL be open to administrators only and SHALL show them every account with its role and whether it is active or deactivated, and the actions allowed for it. Educators and residents SHALL get 403 and the refusal SHALL be recorded as refused access. The start page SHALL link to the list for administrators only.

#### Scenario: Administrator lists accounts
- **WHEN** an administrator opens the account list
- **THEN** it shows administrator, educator and resident accounts

#### Scenario: Status and actions shown
- **WHEN** an administrator opens the account list with an active educator, a deactivated educator and their own account
- **THEN** the active educator has buttons to reset the password, deactivate and change the role, the deactivated one shows "deaktiviert" and only a button to reactivate, and their own account has no buttons

#### Scenario: Educator opens the list
- **WHEN** an educator requests the account list
- **THEN** the server responds with 403, shows no account data, and `access.denied` is recorded

#### Scenario: Resident opens the list
- **WHEN** a resident requests the account list
- **THEN** the server responds with 403

#### Scenario: No link for educators
- **WHEN** an educator opens the start page
- **THEN** it has no link to the account list
