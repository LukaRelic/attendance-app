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
An account SHALL store only a username, a role, a password hash, the state of a temporary password and creation and change times. It SHALL NOT store an email address, a real name or a plain-text password.

#### Scenario: Account created with minimal data
- **WHEN** an administrator creates an account
- **THEN** the stored account contains a username, a role and an Argon2id hash, and no plain-text password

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
`npm run recover-admin -- <username>`, run by hand in an interactive terminal on the server, SHALL give an administrator account a new temporary password, print it once and end that account's sessions. It SHALL refuse accounts that are not administrators and refuse to run when its output is not a terminal.

#### Scenario: Locked-out administrator
- **WHEN** the only administrator has forgotten their password and an operator runs the command with that username
- **THEN** the old password and sessions stop working, and the printed temporary password works once and requires a new password

#### Scenario: Not an administrator
- **WHEN** the command is run with an educator's username
- **THEN** nothing changes and the command fails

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
