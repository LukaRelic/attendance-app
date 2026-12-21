# attendance-check Specification

## Purpose

Defines the daily 8 p.m. check in which educators go through the rooms and mark each resident present or absent: which check is open, how marks are saved and corrected, how simultaneous taps are handled, and what the overview shows.

## Requirements

### Requirement: One check per date with a fixed closing time
There SHALL be one check per calendar date. The check for a date SHALL be open from 06:00 on that date until 06:00 the next morning, in the time zone `Europe/Vienna`, also across daylight saving time changes. The server SHALL decide this from its own clock, never from the request.

#### Scenario: Current check after midnight
- **WHEN** an educator opens the check at 00:30 Vienna time on 15 March
- **THEN** the open check is the one for 14 March

#### Scenario: Next check from 06:00
- **WHEN** an educator opens the check at 06:00 Vienna time on 15 March
- **THEN** the open check is the one for 15 March, with every resident not yet checked

#### Scenario: Spring daylight saving change
- **WHEN** the clocks move from 02:00 to 03:00 on the night after the check for 27 March 2027, and a mark for that check arrives at 05:59 Vienna time (03:59 UTC)
- **THEN** it is accepted, and the same mark at 06:00 Vienna time (04:00 UTC) is refused as closed

#### Scenario: Autumn daylight saving change
- **WHEN** the clocks move from 03:00 back to 02:00 on the night after the check for 30 October 2027, and a mark for that check arrives at 05:59 Vienna time (04:59 UTC)
- **THEN** it is accepted, and the same mark at 06:00 Vienna time (05:00 UTC) is refused as closed

### Requirement: Educators see the open check and the last closed one
Educators SHALL see the open check and the check that closed most recently, which is read-only and shows no forms. Any other date SHALL answer 404. The pages SHALL say which date they show and whether it is open.

#### Scenario: Last night's check in the morning
- **WHEN** an educator opens the check for 14 March at 07:00 on 15 March
- **THEN** the page shows the saved marks for 14 March, says the check is closed, and has no buttons to mark or correct

#### Scenario: Older check not shown
- **WHEN** an educator requests the check for 13 March at 07:00 on 15 March
- **THEN** the server responds with 404

### Requirement: Three states
Each resident SHALL have exactly one of three states in a check: present, absent or not yet checked. A resident without a mark SHALL be not yet checked. A mark SHALL always be set by an educator and SHALL show that educator's username and the time in Vienna time. No mark SHALL go back to not yet checked.

#### Scenario: Mark shows who and when
- **WHEN** educator `erik.betreuer` marks a resident present at 20:04 Vienna time
- **THEN** the room page shows the resident as present, with `erik.betreuer` and `20:04`

#### Scenario: No way back to not yet checked
- **WHEN** an educator sends a mark with the state "not yet checked" or any other unknown state
- **THEN** the server refuses it with 400 and the mark is unchanged

### Requirement: Rooms checked in order of position number
The check SHALL show one room per page, in order of the rooms' position numbers, with links to the previous and the next room and to the overview. Each page SHALL list the room's current residents by family name and first name.

#### Scenario: Next room
- **WHEN** an educator on the room with position number 3 follows the link to the next room, and there is no room with position number 4
- **THEN** the page for the room with the next higher position number opens

#### Scenario: Empty room
- **WHEN** an educator opens a room without residents
- **THEN** the page says the room has no residents and offers the link to the next room

### Requirement: One tap per resident without JavaScript
Each resident not yet checked SHALL have a Present and an Absent button, each a plain HTML form post. There SHALL be no button that marks a whole room. After a successful tap, the server SHALL redirect back to the same room page at that resident, which shows what the server saved.

#### Scenario: Tap saves and reloads
- **WHEN** an educator taps Present for a resident not yet checked
- **THEN** the server saves the mark, answers with a redirect to the room page at that resident, and the page shows the resident as present with the educator and time

#### Scenario: Works without scripts
- **WHEN** the room page is loaded
- **THEN** it contains no script, and every button is part of a form that posts to the server

### Requirement: Moving on when a room is complete
When a tap saves the first mark for the last unchecked resident of a room, the server SHALL redirect to the next room by position number that still has unchecked residents, or to the overview if there is none. The page SHALL say that the previous room is complete and link back to it.

#### Scenario: Last resident of a room
- **WHEN** an educator marks the last unchecked resident of the room with position number 3, room 4 has no residents, room 5 is complete and room 6 has an unchecked resident
- **THEN** the server redirects to the page of room 6, which says that the room with position number 3 is complete and links back to it

#### Scenario: Last resident of the whole check
- **WHEN** an educator marks the last unchecked resident of the whole check
- **THEN** the server redirects to the overview, which says that the room is complete and shows every room as fully checked

### Requirement: Staying in the room otherwise
A correction, a repeated tap, or a tap while other residents of the room are still unchecked SHALL redirect back to the same room.

#### Scenario: Correction stays in the room
- **WHEN** an educator corrects a mark in a room where every resident is marked
- **THEN** the server redirects back to that room

### Requirement: Simultaneous taps refused with the current state
Each tap SHALL carry the version of the mark that the educator saw. If the saved mark has changed since then, the server SHALL refuse the tap with 409, change nothing, and show the current state, the educator who set it and the time.

#### Scenario: Two educators mark the same resident at once
- **WHEN** two educators who both saw a resident as not yet checked tap Present and Absent at the same moment
- **THEN** exactly one tap is saved, the other gets 409 with a page showing the saved state, who set it and when, and the database holds one mark

#### Scenario: Stale page
- **WHEN** an educator taps on a page loaded before another educator changed the mark
- **THEN** the server responds with 409, the mark keeps the other educator's state, and the page shows that state

### Requirement: Repeating the saved state changes nothing
A tap for the state that is already saved SHALL change nothing, whatever version it carries, and SHALL redirect back to the room page like a successful tap.

#### Scenario: Double tap
- **WHEN** an educator taps Present twice for the same resident
- **THEN** the mark keeps the time and educator of the first tap, its version is unchanged, and no audit entry is written

### Requirement: Corrections need a reason
Changing a saved mark to the other state SHALL be a correction. It SHALL need a reason from a fixed list: "falsch angetippt", "später zurückgekommen" or "sonstiges", with no free text. A correction without a valid reason SHALL be refused with 400. Any educator SHALL be able to correct any mark while the check is open.

#### Scenario: Correction with a reason
- **WHEN** educator B changes a resident marked absent by educator A to present with the reason "später zurückgekommen"
- **THEN** the resident shows as present with educator B and the time, and the version increases

#### Scenario: Correction without a reason
- **WHEN** an educator changes a saved mark to the other state without a reason, or with a reason that is not in the list
- **THEN** the server responds with 400 and the mark is unchanged

#### Scenario: Free text ignored
- **WHEN** a correction request carries an extra text field
- **THEN** the text is not stored anywhere

### Requirement: Corrections recorded in the audit log
Every correction SHALL write an audit entry in the same transaction, with the correcting educator as actor, the time, the resident's account as target, and only the resident's internal ID, the check date and the reason code in its details. The old and new states and the earlier educator are stored in the corrections table, not in the entry. First marks SHALL NOT be audited; the mark itself records who set it and when. Entries written before this change SHALL stay unchanged.

#### Scenario: Correction entry
- **WHEN** an educator corrects a mark from absent to present
- **THEN** one `attendance.corrected` entry holds the educator's account ID as actor, the resident's account ID as target, and details with exactly the resident ID, the date and the reason code, and no state, no previous educator and no names

#### Scenario: Old entries kept
- **WHEN** the migrations of this change run on a database with older `attendance.corrected` entries holding states
- **THEN** those entries are unchanged

### Requirement: Closed checks are read-only
After the check closes, the server SHALL refuse every mark and correction for it with 409, change nothing, and show the saved state read-only. This SHALL hold for pages that were loaded while the check was open.

#### Scenario: Correction refused after 06:00
- **WHEN** an educator loaded the room page at 05:58 and sends a correction at 06:00 Vienna time
- **THEN** the server responds with 409, says the check is closed, shows the saved state, and the mark and audit log are unchanged

#### Scenario: Check crossing midnight
- **WHEN** an educator marks half of the residents at 23:50 and the rest at 00:10 Vienna time
- **THEN** all marks belong to the same date's check, and the overview at 00:15 shows every room as fully checked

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

### Requirement: Check only for educators
Every check route, including the overview, SHALL be open to educators only. Residents and administrators SHALL get 403, nothing SHALL change, and the refusal SHALL be recorded as refused access.

#### Scenario: Resident opens the overview
- **WHEN** a resident requests the overview, a room page or posts a mark
- **THEN** the server responds with 403, shows no names and changes nothing

#### Scenario: Administrator posts a mark
- **WHEN** an administrator posts a mark for a resident
- **THEN** the server responds with 403 and no mark is saved

### Requirement: Resident and check taken from the server
The server SHALL load the resident from the database by internal ID and redirect to the resident's current room. A resident ID that does not exist SHALL answer 404. Room, state labels, educator and time SHALL never be taken from the request.

#### Scenario: Unknown resident
- **WHEN** an educator posts a mark for a resident ID that does not exist
- **THEN** the server responds with 404 and nothing is saved

#### Scenario: Forged educator field
- **WHEN** a mark request carries a field naming another educator or a time
- **THEN** the mark records the logged-in educator and the server's time

### Requirement: Usable on a phone and a tablet
The room page SHALL work without horizontal scrolling at 390 by 844 and 820 by 1180 CSS pixels, and each Present and Absent button SHALL be at least 44 by 44 CSS pixels.

#### Scenario: Phone
- **WHEN** an educator does the check in a browser 390 CSS pixels wide
- **THEN** the page has no horizontal scrolling and every button is at least 44 by 44 CSS pixels

### Requirement: Works with the expected number of residents
The check and the overview SHALL work correctly with 200 residents in 100 rooms and 30 educators.

#### Scenario: Full facility
- **WHEN** 200 residents in 100 rooms are each marked by one of 30 educators
- **THEN** the overview shows all 100 rooms as fully checked and the correct counts

### Requirement: Latest self-report shown on the room page
Each resident's row on a room page SHALL show the resident's latest self-report on or after the reports cut-off next to the buttons, labelled "selbst gemeldet" with the state and time. If the report falls outside the displayed check, it SHALL also show the weekday and date. A resident without such a report SHALL show no report. The overview SHALL use the same report.

#### Scenario: Report during tonight's check
- **WHEN** a resident reported "Ich gehe" at 19:30 Vienna time and an educator opens the open check's room page at 20:04
- **THEN** the resident's row shows "selbst gemeldet: außer Haus, 19:30" next to the Present and Absent buttons

#### Scenario: Old report
- **WHEN** a resident's latest report is "Ich gehe" on Monday 11 January at 17:00, the reports period is 30 days, and an educator opens the check for 14 January
- **THEN** the row shows the report with "Mo., 11.01." and 17:00

#### Scenario: Report past its period
- **WHEN** a resident's latest report is older than the reports period
- **THEN** the room page shows no report for them and the overview doesn't list them under "abwesend, selbst gemeldet außer Haus"

#### Scenario: Report does not mark
- **WHEN** a resident not yet checked has reported "Ich bin zurück"
- **THEN** the resident is still not yet checked, and the row still offers the Present and Absent buttons

### Requirement: Educators still mark every resident themselves
A self-report SHALL NOT set, change or replace an educator's mark, and SHALL NOT count towards present, absent or "fully checked" in the check.

#### Scenario: Room with only reports
- **WHEN** every resident of a room has reported "Ich bin zurück" and none is marked
- **THEN** the overview shows the room as not fully checked and counts every resident as not yet checked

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
