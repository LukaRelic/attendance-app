# access-control Specification

## Purpose

Defines how the server decides, for every protected request, whether the logged-in user's role allows it, and how refusals behave, so that hidden buttons are never the only protection.

## Requirements

### Requirement: Every route declares who may use it
Every route SHALL declare whether it is public or which roles may use it, and the server SHALL check that declaration before the route runs. Only the login page, the login request and static styles SHALL be public. A route without a declaration SHALL make the application refuse to start.

#### Scenario: Undeclared route
- **WHEN** a developer registers a route without declaring its access rule
- **THEN** the application fails to start and an automated test reports it

### Requirement: Not logged in
A request to a protected route without a valid session SHALL NOT run the route. Page requests SHALL be redirected to the login page; other requests SHALL get 401.

#### Scenario: Page without session
- **WHEN** a visitor without a session requests the account list
- **THEN** the response redirects to the login page and shows no account data

#### Scenario: POST without session
- **WHEN** a visitor without a session sends a password reset request
- **THEN** the server responds with 401 and nothing changes

### Requirement: Wrong role refused
A request from a logged-in user whose role the route does not allow SHALL be refused with 403, SHALL change nothing, and SHALL be recorded in the audit log as refused access.

#### Scenario: Resident opens administrator page
- **WHEN** a resident requests the form for creating accounts
- **THEN** the server responds with 403, shows a German message without account data, and the audit log records refused access

#### Scenario: Educator does administrator work
- **WHEN** an educator sends a request to create an account
- **THEN** the server responds with 403 and no account is created

### Requirement: Rules about the target account checked on the server
Where permission depends on the target account, such as an administrator resetting a password, the server SHALL load the target and check its role on the server. Identifiers or roles sent by the browser SHALL never decide permission.

#### Scenario: Forged role in the request
- **WHEN** an educator sends a reset request for an administrator's account and adds a field claiming the target is a resident
- **THEN** the server ignores the field and responds with 403

#### Scenario: Administrator resets own account with a forged target
- **WHEN** an administrator sends a reset request for their own account and adds a field naming another account
- **THEN** the server ignores the field and responds with 403

### Requirement: Role taken from the database on every request
The server SHALL read the user's role from the database for every request, not from the cookie or the browser, so a role change in the database takes effect on the next request.

#### Scenario: Role changed in the database
- **WHEN** an educator's role is changed to resident in the database while the educator is logged in
- **THEN** the next request to an educator page is refused with 403

### Requirement: Residents act only on their own data
Routes for residents SHALL act only on the resident linked to the logged-in account. They SHALL take no resident or account identifier from the path, query or body.

#### Scenario: Forged identifiers on a resident route
- **WHEN** a resident sends a request to a residents' route with a `residentId` or `userId` naming another resident in the query or body
- **THEN** only the logged-in resident's data is read or changed

### Requirement: Residents refused on staff routes
Residents SHALL get 403 on every staff route of stages 1, 2 and 4a that is not open to all roles, nothing SHALL change, and the refusal SHALL be recorded as refused access.

#### Scenario: Resident on the check and set-up routes
- **WHEN** a resident requests any route under `/accounts`, `/rooms`, `/residents` or `/check`
- **THEN** the server responds with 403 and changes nothing

#### Scenario: Resident on the absence and history routes
- **WHEN** a resident requests any route under `/absences` or `/history`
- **THEN** the server responds with 403, changes nothing and shows no names

### Requirement: Account changes checked against the database
For deactivation, reactivation and role changes, the server SHALL load the target account and check its role and status in the database, and SHALL check in the same transaction that the acting administrator is still active. Identifiers, roles or statuses sent by the browser SHALL never decide permission.

#### Scenario: Forged role field
- **WHEN** an administrator sends a role change for a resident account and adds a field claiming the target is an educator
- **THEN** the server ignores the field, responds with 400 and the role is unchanged

#### Scenario: Acting administrator deactivated in the meantime
- **WHEN** an administrator's request to deactivate an educator arrives after another administrator deactivated the first one, from a page loaded before
- **THEN** the request is refused and the educator stays active
