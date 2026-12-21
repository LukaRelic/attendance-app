# Spec Delta

## MODIFIED Requirements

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
