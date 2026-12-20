# rooms-and-residents Specification

## Purpose

Defines the rooms of the facility and the residents who live in them, so that the 8 p.m. check can go through the rooms in a fixed order, and how administrators set both up.

## Requirements

### Requirement: Rooms have a name and a position number
A room SHALL have a name of 1 to 40 characters and a position number from 1 to 9999. Names and position numbers SHALL each be unique. The position number SHALL set the order of rooms in the check and the overview.

#### Scenario: Room created
- **WHEN** an administrator submits the room form with the name `Zimmer 12` and the position number 12
- **THEN** the room exists and appears in the room list ordered by its position number

#### Scenario: Duplicate position number refused
- **WHEN** an administrator creates a room with position number 12 and another room already has position number 12
- **THEN** the server refuses the request with a German validation error and creates no room

#### Scenario: Invalid input refused
- **WHEN** an administrator submits an empty name, a name of 41 characters, the position number 0, 10000 or `zwölf`
- **THEN** the server refuses the request with a German validation error and creates no room

### Requirement: Resident record linked to one resident account
Every resident record SHALL hold a first name and a family name, belong to exactly one room, and be linked to exactly one account with the role resident. No account SHALL be linked to more than one resident record. Accounts SHALL still store no names.

#### Scenario: Account role checked by the database
- **WHEN** code tries to link a resident record to an educator's account
- **THEN** the database refuses it

#### Scenario: No names in the account
- **WHEN** a resident is created with the names `Lina` and `Beispiel`
- **THEN** the names are stored in the resident record only, and the account row contains neither

### Requirement: Names validated
First and family names SHALL each have 1 to 60 characters after trimming and Unicode normalization, start with a letter, and contain only letters, combining marks, spaces, hyphens, apostrophes and periods.

#### Scenario: Valid names with accents and hyphens
- **WHEN** an administrator creates a resident with the first name `Zoë-Marie` and the family name `O'Beispiel`
- **THEN** the resident is created with exactly these names

#### Scenario: Invalid names refused
- **WHEN** an administrator submits an empty first name, a family name of 61 characters, or the name `<script>`
- **THEN** the server refuses the request with a German validation error and creates neither a resident nor an account

### Requirement: Administrators create a resident and the account together
Only administrators SHALL create residents. The form SHALL take a username, a first name, a family name and a room. One transaction SHALL create the resident account and the resident record, and the response SHALL show the temporary password once, marked not to be cached. If any part fails, nothing SHALL be created.

#### Scenario: Resident created
- **WHEN** an administrator submits the username `lina.beispiel`, the names `Lina` and `Beispiel` and an existing room
- **THEN** a resident account and a resident record in that room exist, the response shows the temporary password once with `Cache-Control: no-store`, and the account must change its password at first login

#### Scenario: Taken username creates nothing
- **WHEN** an administrator creates a resident with a username that already exists
- **THEN** the server refuses the request with a German validation error, and no account and no resident record are created

#### Scenario: Unknown room refused
- **WHEN** an administrator submits a room identifier that does not exist or is not a valid identifier
- **THEN** the server refuses the request with a German validation error and creates nothing

### Requirement: Administrators move a resident to another room
Only administrators SHALL move a resident to another room. The resident and the room SHALL be loaded from the database. A move SHALL keep the resident's attendance marks, and the resident SHALL appear in the new room in the check from the next page load.

#### Scenario: Resident moved
- **WHEN** an administrator moves a resident from room A to room B
- **THEN** the resident belongs to room B, and an audit entry records the move with the resident's ID and both room IDs

#### Scenario: Move to the same room
- **WHEN** an administrator moves a resident to the room they already belong to
- **THEN** nothing changes and no audit entry is written

#### Scenario: Marks follow the resident
- **WHEN** a resident marked present tonight is moved to another room while the check is open
- **THEN** the resident shows as present in the new room

### Requirement: Administrators see rooms and residents
Administrators SHALL see a list of rooms in order of position number, with the residents of each room by name and username, and the forms to create rooms and residents and to move residents. Educators SHALL see residents and rooms in the check only.

#### Scenario: Administrator opens the room list
- **WHEN** an administrator opens the room list
- **THEN** it shows every room by position number with its residents

#### Scenario: Educator opens the room list
- **WHEN** an educator opens the room list or one of its forms
- **THEN** the server responds with 403 and shows no names

### Requirement: Set-up routes refused to other roles
Every route that shows or changes rooms or residents for set-up SHALL be refused with 403 for educators and residents, change nothing, and be recorded as refused access.

#### Scenario: Educator creates a room
- **WHEN** an educator posts the room form
- **THEN** the server responds with 403 and no room is created

#### Scenario: Resident moves a resident
- **WHEN** a resident posts the move form
- **THEN** the server responds with 403 and the resident's room is unchanged

### Requirement: Names never in logs or audit entries
Application logs, error pages and audit entries SHALL NOT contain first or family names. Audit entries SHALL refer to residents and rooms by internal ID only, and SHALL NOT contain room names.

#### Scenario: Set-up leaves no names behind
- **WHEN** an administrator creates a room and a resident and moves the resident, with a captured log
- **THEN** no log line and no audit entry contains the resident's names or the room names
