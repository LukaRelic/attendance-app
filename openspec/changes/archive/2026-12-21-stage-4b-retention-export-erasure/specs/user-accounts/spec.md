# Spec Delta

## MODIFIED Requirements

### Requirement: Minimal account data
An account SHALL store only a username, a role, a password hash, the state of a temporary password, creation and change times and, if deactivated, the time of deactivation and, if erased, the time of erasure. It SHALL NOT store an email address, a real name or a plain-text password.

#### Scenario: Account created with minimal data
- **WHEN** an administrator creates an account
- **THEN** the stored account contains a username, a role and an Argon2id hash, and no plain-text password

#### Scenario: Deactivation stores only the time
- **WHEN** an administrator deactivates an account
- **THEN** the account row gains the time of deactivation and no other personal data

#### Scenario: Erasure stores only the time
- **WHEN** an administrator erases a staff account
- **THEN** the remaining placeholder row has the time of erasure, a `geloescht-` username, and no other data of the person

### Requirement: Only administrators see the account list
The account list SHALL be open to administrators only and SHALL show them every account with its role and whether it is active, deactivated or erased, and the actions allowed for it. Educators and residents SHALL get 403 and the refusal SHALL be recorded as refused access. The start page SHALL link to the list for administrators only.

#### Scenario: Administrator lists accounts
- **WHEN** an administrator opens the account list
- **THEN** it shows administrator, educator and resident accounts

#### Scenario: Status and actions shown
- **WHEN** an administrator opens the account list with an active educator, a deactivated educator, an erased educator and their own account
- **THEN** the active educator has buttons to reset the password, deactivate, change the role and export; the deactivated one shows "deaktiviert" and buttons to reactivate and export and a link to the erasure page; the erased one shows "gelöscht" and no buttons; and their own account has only the export button

#### Scenario: Educator opens the list
- **WHEN** an educator requests the account list
- **THEN** the server responds with 403, shows no account data, and `access.denied` is recorded

#### Scenario: Resident opens the list
- **WHEN** a resident requests the account list
- **THEN** the server responds with 403

#### Scenario: No link for educators
- **WHEN** an educator opens the start page
- **THEN** it has no link to the account list
