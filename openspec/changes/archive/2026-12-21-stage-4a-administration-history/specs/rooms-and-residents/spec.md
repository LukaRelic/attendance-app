# Spec Delta

## ADDED Requirements

### Requirement: Administrators change a room's name and position number
Only administrators SHALL change a room's name and position number, with the same rules as when creating a room. A change SHALL keep the room's residents and marks, and the check SHALL use the new order from the next page load. Submitting the current values SHALL change nothing.

#### Scenario: Room renamed and moved in the order
- **WHEN** an administrator changes the room `Zimmer 12` at position 12 to the name `Ahorn` and position 3
- **THEN** the room is called `Ahorn`, comes at position 3 in the room list and the check, keeps its residents, and an audit entry records the change with the room ID only

#### Scenario: Taken name or position
- **WHEN** an administrator changes a room's position number to one another room already has, or its name to another room's name
- **THEN** the server refuses the request with a German validation error and the room is unchanged

#### Scenario: Invalid input
- **WHEN** an administrator submits an empty name, a name of 41 characters, the position number 0 or `zwölf`
- **THEN** the server refuses the request with a German validation error and the room is unchanged

#### Scenario: Unknown room
- **WHEN** an administrator submits the form for a room ID that doesn't exist
- **THEN** the server responds with 404

#### Scenario: Nothing changed
- **WHEN** an administrator submits a room's current name and position
- **THEN** nothing changes and no audit entry is written

### Requirement: Administrators correct a resident's names
Only administrators SHALL change a resident's first and family name, with the same validation as when creating a resident. The resident's account, room and records SHALL stay unchanged. Submitting the current names SHALL change nothing.

#### Scenario: Name corrected
- **WHEN** an administrator changes a resident's family name from `Beispeil` to `Beispiel`
- **THEN** the resident is listed as `Beispiel` in the room list and the check, the username and room are unchanged, and an audit entry records the change with the resident ID only

#### Scenario: Invalid name
- **WHEN** an administrator submits an empty first name or the name `<script>`
- **THEN** the server refuses the request with a German validation error and the names are unchanged

#### Scenario: Unknown or deactivated resident
- **WHEN** an administrator submits the form for a resident ID that doesn't exist or for a deactivated resident
- **THEN** the server responds with 404 and nothing changes

### Requirement: Deactivated residents leave the room list
The administrators' room list SHALL show only residents whose account is active. A deactivated resident SHALL NOT be moved to another room; the server SHALL answer 404.

#### Scenario: Deactivated resident hidden
- **WHEN** an administrator deactivates a resident and opens the room list
- **THEN** the resident is no longer listed in their room, and the resident record still exists

#### Scenario: Deactivated resident moved
- **WHEN** an administrator posts the move form for a deactivated resident
- **THEN** the server responds with 404 and the resident's room is unchanged

## MODIFIED Requirements

### Requirement: Administrators see rooms and residents
Administrators SHALL see a list of rooms in order of position number, with the active residents of each room by name and username, and the forms to create rooms and residents, to change a room's name and position, to correct a resident's names and to move residents, and a link to each resident's absences page. Educators SHALL see residents and rooms in the check only.

#### Scenario: Administrator opens the room list
- **WHEN** an administrator opens the room list
- **THEN** it shows every room by position number with its active residents and the forms to change rooms and residents

#### Scenario: Educator opens the room list
- **WHEN** an educator opens the room list or one of its forms
- **THEN** the server responds with 403 and shows no names

### Requirement: Names never in logs or audit entries
Application logs, error pages and audit entries SHALL NOT contain first or family names. Audit entries SHALL refer to residents and rooms by internal ID only, and SHALL NOT contain room names.

#### Scenario: Set-up leaves no names behind
- **WHEN** an administrator creates a room and a resident and moves the resident, with a captured log
- **THEN** no log line and no audit entry contains the resident's names or the room names

#### Scenario: Renaming leaves no names behind
- **WHEN** an administrator renames a room and corrects a resident's names, with a captured log
- **THEN** no log line and no audit entry contains the old or the new names
