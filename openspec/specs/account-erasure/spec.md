# account-erasure Specification

## Purpose

Lets an administrator erase a deactivated account for good, with the checks done inside the database, removing a resident's data and turning a staff account into an anonymous placeholder.

## Requirements

### Requirement: Confirmation page for erasure
An administrator SHALL reach an erasure page for a deactivated account that hasn't been erased, from the account list. The page SHALL show the username and role, a warning that erasure can't be undone and that backups keep the data until they expire, an export button, and a form where the username must be typed.

#### Scenario: Open the page
- **WHEN** an administrator opens the erasure page of deactivated resident `lina.beispiel`
- **THEN** the page shows `lina.beispiel`, the warning, an export button and an empty username field

#### Scenario: Active account
- **WHEN** an administrator opens the erasure page of an active account
- **THEN** the server responds with 409 and shows no form

### Requirement: Erasure checked inside the database
Erasure SHALL go through one database function that, under the administrator lock of stage 4a and the retention lock, checks that the actor is an active administrator, that the target exists, isn't the actor, isn't erased and is deactivated, and that the typed username matches. Any failed check SHALL change nothing.

#### Scenario: Wrong username
- **WHEN** an administrator types `lina.beispie` for `lina.beispiel`
- **THEN** the server responds with 400, shows the page again with an error, and nothing is erased

#### Scenario: Active account
- **WHEN** an administrator posts the erasure of an active account with its correct username
- **THEN** the server responds with 409 and nothing is erased

#### Scenario: Actor no longer administrator
- **WHEN** the function is called with an actor who is an educator or a deactivated administrator
- **THEN** it refuses and nothing is erased

#### Scenario: Retention running
- **WHEN** an administrator erases an account while a retention run holds its lock
- **THEN** the server responds with 409 asking to try again later, and nothing is erased

### Requirement: Nobody erases themselves or the last administrator
Erasure SHALL be refused for the actor's own account and for the last administrator. The own-account refusal SHALL be recorded as refused access.

#### Scenario: Own account
- **WHEN** an administrator posts the erasure of their own account
- **THEN** the server responds with 403, nothing is erased and `access.denied` is recorded

### Requirement: Erasing a resident removes their data
Erasing a resident SHALL delete, in one transaction, their account, resident record, marks, corrections, self-reports, excused absences, sessions and known devices. Data of other residents and staff SHALL stay.

#### Scenario: Resident erased
- **WHEN** an administrator erases deactivated resident Lina, who has marks, a correction, reports and a range
- **THEN** none of these rows exists any more, Lina's username can't log in, and another resident's marks and reports are unchanged

### Requirement: Erasing staff leaves a placeholder
Erasing an educator or administrator SHALL replace the username with `geloescht-` and 8 random hexadecimal digits, set a password hash that no password matches, record the erasure time and delete their sessions and known devices. Their marks, corrections and recorded ranges SHALL stay and point to the placeholder.

#### Scenario: Educator erased
- **WHEN** an administrator erases deactivated educator `erik.betreuer` who marked residents
- **THEN** the account is named like `geloescht-3fa9c01b`, nobody can log in with it, `erik.betreuer` doesn't exist any more, and the marks show the placeholder as the marking educator

### Requirement: Audit entries stay after erasure
Erasure SHALL NOT delete or change audit entries. They SHALL stay until the audit period ends. Every erasure SHALL write `account.erased` with the actor's account ID or the actor label and the target's account ID, and no name or username.

#### Scenario: Entries after erasure
- **WHEN** an administrator erases a resident who had logged in before
- **THEN** the earlier `login.succeeded` entries still exist, and one `account.erased` entry holds only the administrator's ID, the resident's account ID and the role

### Requirement: Reactivation and erasure don't overlap
A reactivation and an erasure of the same account at the same moment SHALL run one after the other: either the account is reactivated and not erased, or it is erased and the reactivation finds nothing.

#### Scenario: Same moment
- **WHEN** one administrator reactivates and another erases the same deactivated account at the same moment
- **THEN** exactly one of them succeeds, and an erased account is never active

### Requirement: Erasure only for administrators
The erasure routes SHALL be open to administrators only. Educators and residents SHALL get 403, nothing SHALL change, and the refusal SHALL be recorded as refused access.

#### Scenario: Educator or resident erases
- **WHEN** an educator or resident requests the erasure page or posts an erasure with the correct username
- **THEN** the server responds with 403 and nothing is erased
