# Spec Delta

## MODIFIED Requirements

### Requirement: Residents refused on staff routes
Residents SHALL get 403 on every staff route of stages 1, 2 and 4a that is not open to all roles, nothing SHALL change, and the refusal SHALL be recorded as refused access.

#### Scenario: Resident on the check and set-up routes
- **WHEN** a resident requests any route under `/accounts`, `/rooms`, `/residents` or `/check`
- **THEN** the server responds with 403 and changes nothing

#### Scenario: Resident on the absence and history routes
- **WHEN** a resident requests any route under `/absences` or `/history`
- **THEN** the server responds with 403, changes nothing and shows no names

## ADDED Requirements

### Requirement: Account changes checked against the database
For deactivation, reactivation and role changes, the server SHALL load the target account and check its role and status in the database, and SHALL check in the same transaction that the acting administrator is still active. Identifiers, roles or statuses sent by the browser SHALL never decide permission.

#### Scenario: Forged role field
- **WHEN** an administrator sends a role change for a resident account and adds a field claiming the target is an educator
- **THEN** the server ignores the field, responds with 400 and the role is unchanged

#### Scenario: Acting administrator deactivated in the meantime
- **WHEN** an administrator's request to deactivate an educator arrives after another administrator deactivated the first one, from a page loaded before
- **THEN** the request is refused and the educator stays active
