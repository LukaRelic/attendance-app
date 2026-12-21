# attendance-history Specification

## Purpose

Lets educators look back at any past check date, read-only, with its marks, corrections and excused absences, and records every such view in the audit log.

## Requirements

### Requirement: Educators open any past check date
Educators SHALL be able to open the history of any real calendar date before the open check's date and on or after the marks cut-off, which is the open check date minus the marks period. The page SHALL be read-only, contain no form that changes data and no script, and say which date it shows. A date that isn't before the open check, is before the marks cut-off, or isn't a real date, SHALL answer 404. A missing or non-positive marks period SHALL make every date answer 404.

#### Scenario: Last week's check
- **WHEN** an educator opens the history for 7 January 2027 during the check for 14 January
- **THEN** the page shows the marks saved for 7 January and has no buttons to mark or correct

#### Scenario: Open check or future date
- **WHEN** an educator requests the history for the open check's date, a later date or `2027-02-30`
- **THEN** the server responds with 404 and writes no `history.viewed` entry

#### Scenario: Before the marks period
- **WHEN** the marks period is 30 days, the open check is 14 March 2027, the retention command hasn't run, and an educator requests 11 February and 12 February
- **THEN** 11 February answers 404 and writes no `history.viewed` entry, and 12 February shows its marks

#### Scenario: Choosing a date
- **WHEN** an educator opens the history start page and submits a date with its date field
- **THEN** the server redirects to that date's history page

### Requirement: Marks and states in history
The history page SHALL list rooms by position number and, in each, the residents by family name and first name, with their state on that date: present or absent with the educator's username and time, or not yet checked. It SHALL show the counts of present, absent and not yet checked residents. Residents SHALL be grouped by their current room.

#### Scenario: Mark shown with who and when
- **WHEN** educator `erik.betreuer` marked a resident absent at 20:10 on 7 January
- **THEN** the history for 7 January shows the resident as absent with `erik.betreuer` and `20:10`

### Requirement: Which residents appear in history
A resident SHALL appear in a date's history if they have a mark on that date, or if their record existed before that check closed and they weren't deactivated before it opened. Deactivated residents with a mark SHALL be labelled "deaktiviert".

#### Scenario: Resident created later
- **WHEN** a resident's record was created on 10 January and an educator opens the history for 7 January
- **THEN** the resident is not listed

#### Scenario: Deactivated resident with a mark
- **WHEN** a resident marked present on 7 January was deactivated on 9 January
- **THEN** the history for 7 January lists them as present and labelled "deaktiviert"

### Requirement: Corrections in history
The history page SHALL list every correction made to that date's marks, in the order they were made, each with the time, the resident's name, the old and the new state, the reason, the educator who set the old state and the correcting educator. If the date is before the corrections cut-off, the page SHALL list no corrections.

#### Scenario: Correction listed
- **WHEN** educator A marked a resident absent at 20:05 on 7 January and educator B corrected it to present at 21:30 with the reason "später zurückgekommen"
- **THEN** the history for 7 January shows the resident as present with B and 21:30, and lists the correction with 21:30, "abwesend", "anwesend", "später zurückgekommen", A and B

#### Scenario: Corrections period shorter than marks
- **WHEN** the marks period is 60 days, the corrections period 30 days, and a correction was made for a date 40 days before the open check
- **THEN** that date's history shows the marks and no correction, and the correction is still stored until the retention command runs

### Requirement: Excused absences in history
The history page SHALL show, next to each resident whose range that hasn't been cancelled covers the date, "entschuldigt bis" with the range's last date. Cancelled ranges SHALL NOT be shown, and neither SHALL ranges whose last date is before the excused absences cut-off.

#### Scenario: Excused on that date
- **WHEN** a resident had a range from 6 to 8 January and an educator opens the history for 7 January
- **THEN** the resident's row shows "entschuldigt bis" with 8 January

#### Scenario: Range past its period
- **WHEN** a range ended before the excused absences cut-off and the date is still inside the marks period
- **THEN** the history for a date in that range shows no "entschuldigt bis" for the resident

### Requirement: History only for educators
Every history route SHALL be open to educators only. Residents and administrators SHALL get 403, nothing SHALL change, and the refusal SHALL be recorded as refused access.

#### Scenario: Resident opens history
- **WHEN** a resident requests a history page
- **THEN** the server responds with 403, shows no names and writes no `history.viewed` entry

#### Scenario: Administrator opens history
- **WHEN** an administrator requests a history page
- **THEN** the server responds with 403

### Requirement: Every history view recorded
Every successful view of a date's history page SHALL write one `history.viewed` entry with the educator's account ID as actor and the date viewed in its details, and no names or other personal data.

#### Scenario: Two views
- **WHEN** an educator opens the history for 7 January twice
- **THEN** there are two `history.viewed` entries with that educator as actor and `2027-01-07` in their details
