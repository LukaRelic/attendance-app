# Spec Delta

## ADDED Requirements

### Requirement: Only active residents take part in the check
Room pages, the overview, the counts and "fully checked" SHALL include only residents whose account is active. A mark for a deactivated resident SHALL be refused with 404 and nothing SHALL be saved. Marks saved before the deactivation SHALL stay stored.

#### Scenario: Resident deactivated during the check
- **WHEN** a resident marked present tonight is deactivated and an educator reloads the overview
- **THEN** the resident is not listed or counted, and their mark still exists in the database

#### Scenario: Last unchecked resident deactivated
- **WHEN** the only unchecked resident of a room is deactivated
- **THEN** the overview shows the room as fully checked

#### Scenario: Mark for a deactivated resident
- **WHEN** an educator posts a mark for a deactivated resident from a page loaded before the deactivation
- **THEN** the server responds with 404 and no mark is saved

### Requirement: Corrections stored in their own table
Every correction SHALL also be stored, in the same transaction as the changed mark, in a separate table with the check date, the resident, the old state, the new state, the reason code, the educator who set the old state, the correcting educator and the server's time. The database SHALL reject updates, deletes and truncation of that table. First marks, repeated taps and refused corrections SHALL store nothing there.

#### Scenario: Correction stored
- **WHEN** educator B corrects a resident marked absent by educator A to present with the reason "später zurückgekommen" at 21:30
- **THEN** one stored correction holds the date, the resident, `absent`, `present`, `returned_later`, A, B and 21:30, and the `attendance.corrected` audit entry is written as before

#### Scenario: Refused correction stores nothing
- **WHEN** a correction is refused with 409 because the check closed or the page was stale, or with 400 because the reason is missing
- **THEN** no correction is stored

#### Scenario: Correction rows can't be changed
- **WHEN** an SQL UPDATE, DELETE or TRUNCATE is run on the corrections table with the application's database connection
- **THEN** the database raises an error and the stored corrections are unchanged

### Requirement: Excused absences shown on the room page
Each resident's row on a room page SHALL show "entschuldigt bis" with the last date of their range when a range that hasn't been cancelled covers the displayed check. It SHALL appear whatever the resident's state, and the buttons SHALL stay the same.

#### Scenario: Excused resident on the room page
- **WHEN** a resident has a range from 14 to 17 January and an educator opens the room page of the check for 14 January
- **THEN** the resident's row shows "entschuldigt bis" with 17 January, and still offers the Present and Absent buttons if the resident isn't marked

#### Scenario: Range not covering the date
- **WHEN** a resident has a range from 15 to 17 January and an educator opens the check for 14 January
- **THEN** the row shows no excused absence

### Requirement: Link to the absences page from the open check
Each resident's row on a room page of the open check SHALL link to that resident's absences page. The read-only last closed check SHALL show no such link.

#### Scenario: Link in the open check
- **WHEN** an educator opens a room page of the open check
- **THEN** each resident's row links to their absences page

## MODIFIED Requirements

### Requirement: Overview of the check
The overview SHALL list the rooms by position number and show whether each is fully checked, meaning every active resident has a mark. It SHALL list residents not yet checked with their room, latest self-report and any excused range. It SHALL list absent residents with their room in three groups, in this order: "abwesend, ohne Meldung", "abwesend, selbst gemeldet außer Haus", "abwesend, entschuldigt". It SHALL show counts of present, absent and not yet checked.

#### Scenario: Partly checked
- **WHEN** a room has three residents, two marked present and one not yet checked, and another room has every resident marked
- **THEN** the overview shows the first room as not fully checked with the unchecked resident listed, and the second as fully checked

#### Scenario: Absent residents listed
- **WHEN** a resident is marked absent
- **THEN** the overview lists them as absent with their room

#### Scenario: Absent residents split by report
- **WHEN** resident A is marked absent and has no report, resident B is marked absent and last reported "Ich bin zurück", and resident C is marked absent and last reported "Ich gehe"
- **THEN** A and B are listed under "abwesend, ohne Meldung", C is listed under "abwesend, selbst gemeldet außer Haus" with the report's time, the first group comes before the second, and the absent count is 3

#### Scenario: Excused absent resident
- **WHEN** resident D is marked absent, last reported "Ich gehe", and has a range covering tonight's check that ends on 17 January
- **THEN** D is listed only under "abwesend, entschuldigt" with "entschuldigt bis" and 17 January, that group comes after the other two, and D is counted as absent

#### Scenario: Unchecked resident with a report
- **WHEN** a resident not yet checked last reported "Ich gehe" at 19:30
- **THEN** their row in the list of residents not yet checked shows "selbst gemeldet: außer Haus, 19:30"

#### Scenario: Unchecked excused resident
- **WHEN** a resident not yet checked has a range covering tonight's check
- **THEN** their row in the list of residents not yet checked shows "entschuldigt bis" with the range's last date, and they are counted as not yet checked
