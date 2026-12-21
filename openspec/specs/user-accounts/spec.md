# user-accounts Specification

## Purpose

Defines who has an account, which role it carries, how accounts come into existence, including the very first administrator, and who may reset whose password.

## Requirements

### Requirement: Three fixed roles
Every account SHALL have exactly one role: administrator, educator or resident. No other role SHALL exist, and the role SHALL be stored on the server, never taken from the request.

#### Scenario: Unknown role refused
- **WHEN** an administrator submits the account form with a role other than administrator, educator or resident
- **THEN** the server refuses the request with a validation error and creates no account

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

### Requirement: Usernames assigned by administrators
Usernames SHALL be 3 to 32 characters from lowercase letters a to z, digits, dot, hyphen and underscore. Input SHALL be lowercased before checking and storing, and usernames SHALL be unique.

#### Scenario: Duplicate username refused
- **WHEN** an administrator creates an account with username `Mia.Muster` and an account `mia.muster` exists
- **THEN** the server refuses the request with a validation error and creates no account

#### Scenario: Invalid username refused
- **WHEN** an administrator creates an account with username `a b` or with 33 characters
- **THEN** the server refuses the request with a validation error

### Requirement: Administrators create accounts
Only administrators SHALL create accounts. The account form SHALL create administrator and educator accounts; resident accounts SHALL be created only together with their resident record and room, so that every resident appears in the check. There SHALL be no self-registration. A new account SHALL get a temporary password that is shown once to the creating administrator.

#### Scenario: Administrator creates an educator
- **WHEN** an administrator submits a valid username with the role educator
- **THEN** the account exists, the response shows its temporary password once, and the response is marked not to be cached

#### Scenario: Resident role refused on the account form
- **WHEN** an administrator submits the account form with the role resident
- **THEN** the server refuses it with a German message pointing to the resident form, and creates no account

#### Scenario: Educator cannot create accounts
- **WHEN** an educator or a resident submits the account form
- **THEN** the server responds with 403 and creates no account

#### Scenario: No registration route
- **WHEN** a visitor who is not logged in requests any route that would create an account
- **THEN** the request is refused or redirected to the login page, and no account is created

### Requirement: First administrator created by a server command
A command run by hand on the server SHALL create the first administrator. It SHALL take the username as its only argument and write the generated temporary password once to the terminal and nowhere else.

#### Scenario: First administrator created
- **WHEN** an operator runs the command with username `admin.erika` in an interactive terminal and no administrator exists
- **THEN** an administrator account `admin.erika` with a temporary password exists, the password is written once to standard output, and the command exits with status 0

#### Scenario: Password never stored or logged
- **WHEN** the command creates the first administrator
- **THEN** the temporary password does not appear in the application log, the audit log, the database in plain text, or any file

### Requirement: First-administrator command refuses when an administrator exists
The command SHALL refuse to run, change nothing and exit with a non-zero status if any administrator account exists, including one whose temporary password has not been used yet.

#### Scenario: Second run refused
- **WHEN** an administrator exists and the operator runs the command again with another username
- **THEN** the command prints an error without any password, creates no account and exits with a non-zero status

#### Scenario: Concurrent runs
- **WHEN** two runs of the command start at the same time on an empty database
- **THEN** exactly one administrator is created and the other run refuses

### Requirement: First-administrator command requires an interactive terminal
The command SHALL refuse to run when its standard output is not an interactive terminal, so it cannot be used in automated deploys whose output ends up in CI or container logs.

#### Scenario: Output redirected
- **WHEN** the command is run with its standard output piped or redirected to a file
- **THEN** it prints an error to standard error, creates no account and exits with a non-zero status

### Requirement: Administrator recovery by a server command
`npm run recover-admin -- <username>`, run by hand in an interactive terminal on the server, SHALL give an administrator account a new temporary password, print it once and end that account's sessions. It SHALL refuse accounts that are not administrators or are deactivated, change nothing then, and refuse to run when its output is not a terminal.

#### Scenario: Locked-out administrator
- **WHEN** the only administrator has forgotten their password and an operator runs the command with that username
- **THEN** the old password and sessions stop working, and the printed temporary password works once and requires a new password

#### Scenario: Not an administrator
- **WHEN** the command is run with an educator's username
- **THEN** nothing changes and the command fails

#### Scenario: Deactivated administrator
- **WHEN** the command is run with a deactivated administrator's username
- **THEN** nothing changes and the command fails, saying that the account is deactivated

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

### Requirement: Reset ends sessions and requires a new password
A reset SHALL replace the password with a new temporary password, end every existing session of the target account, and be recorded in the audit log.

#### Scenario: Sessions ended
- **WHEN** a resident is logged in on two devices and an administrator resets the resident's password
- **THEN** both sessions stop working and the next request from either device is sent to the login page

#### Scenario: Old password stops working
- **WHEN** a password has been reset
- **THEN** logging in with the previous password fails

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
