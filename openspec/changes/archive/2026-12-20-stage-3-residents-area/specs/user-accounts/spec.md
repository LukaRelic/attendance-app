# Spec Delta

## MODIFIED Requirements

### Requirement: Who may reset a password
Only administrators SHALL be able to reset passwords, for any account other than their own. Educators and residents SHALL NOT reset any password. The server SHALL enforce this for every request. This reverses the stage 1 decision that educators may reset residents' passwords.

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

### Requirement: Reset ends sessions and requires a new password
A reset SHALL replace the password with a new temporary password, end every existing session of the target account, and be recorded in the audit log.

#### Scenario: Sessions ended
- **WHEN** a resident is logged in on two devices and an administrator resets the resident's password
- **THEN** both sessions stop working and the next request from either device is sent to the login page

#### Scenario: Old password stops working
- **WHEN** a password has been reset
- **THEN** logging in with the previous password fails

## ADDED Requirements

### Requirement: Only administrators see the account list
The account list SHALL be open to administrators only and SHALL show them every account. Educators and residents SHALL get 403 and the refusal SHALL be recorded as refused access. The start page SHALL link to the list for administrators only.

#### Scenario: Administrator lists accounts
- **WHEN** an administrator opens the account list
- **THEN** it shows administrator, educator and resident accounts

#### Scenario: Educator opens the list
- **WHEN** an educator requests the account list
- **THEN** the server responds with 403, shows no account data, and `access.denied` is recorded

#### Scenario: Resident opens the list
- **WHEN** a resident requests the account list
- **THEN** the server responds with 403

#### Scenario: No link for educators
- **WHEN** an educator opens the start page
- **THEN** it has no link to the account list

## REMOVED Requirements

### Requirement: Educators see residents only in the account list
**Reason**: Educators no longer see the account list or reset passwords (issue #1). This reverses the stage 1 decision.
**Migration**: Replaced by "Only administrators see the account list". Educators ask an administrator to reset a resident's password.
