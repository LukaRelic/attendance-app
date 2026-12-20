# Spec Delta

## MODIFIED Requirements

### Requirement: Rules about the target account checked on the server
Where permission depends on the target account, such as an administrator resetting a password, the server SHALL load the target and check its role on the server. Identifiers or roles sent by the browser SHALL never decide permission.

#### Scenario: Forged role in the request
- **WHEN** an educator sends a reset request for an administrator's account and adds a field claiming the target is a resident
- **THEN** the server ignores the field and responds with 403

#### Scenario: Administrator resets own account with a forged target
- **WHEN** an administrator sends a reset request for their own account and adds a field naming another account
- **THEN** the server ignores the field and responds with 403

## ADDED Requirements

### Requirement: Residents act only on their own data
Routes for residents SHALL act only on the resident linked to the logged-in account. They SHALL take no resident or account identifier from the path, query or body.

#### Scenario: Forged identifiers on a resident route
- **WHEN** a resident sends a request to a residents' route with a `residentId` or `userId` naming another resident in the query or body
- **THEN** only the logged-in resident's data is read or changed

### Requirement: Residents refused on staff routes
Residents SHALL get 403 on every route of stages 1 and 2 that is not open to all roles, nothing SHALL change, and the refusal SHALL be recorded as refused access.

#### Scenario: Resident on the check and set-up routes
- **WHEN** a resident requests any route under `/accounts`, `/rooms`, `/residents` or `/check`
- **THEN** the server responds with 403 and changes nothing
