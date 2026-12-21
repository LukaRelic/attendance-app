# excused-absences Specification

## Purpose

Lets educators and administrators record the dates on which a resident is excused, such as a weekend at home, so that the check shows them. An excused absence never replaces an educator's mark.

## Requirements

### Requirement: Staff record an excused absence
Educators and administrators SHALL be able to record an excused absence for an active resident as a range from a first to a last check date, both included. The record SHALL store only the resident, the two dates, who recorded it and when. It SHALL have no reason or free text.

#### Scenario: Weekend at home
- **WHEN** an educator records an excused absence for a resident from 15 January to 17 January 2027 while the open check is the one for 14 January
- **THEN** the range is saved with that educator and the server's time, and the resident's absences page lists it

#### Scenario: Administrator records an absence
- **WHEN** an administrator records an excused absence for a resident
- **THEN** the range is saved with that administrator

#### Scenario: Free text ignored
- **WHEN** an absence request carries an extra text field such as a reason
- **THEN** the text is not stored anywhere

### Requirement: Valid ranges only
The first date SHALL NOT be before the open check's date. The last date SHALL NOT be before the first date, and a range SHALL cover at most 31 check dates. A range SHALL NOT overlap another range of the same resident that hasn't been cancelled. Invalid ranges SHALL be refused with 400 and a German message, and nothing SHALL be saved.

#### Scenario: Range in the past
- **WHEN** an educator records a range starting on 13 January while the open check is the one for 14 January
- **THEN** the server responds with 400 and saves nothing

#### Scenario: Range starting with tonight's check
- **WHEN** an educator records a range from 14 January to 14 January while the open check is the one for 14 January
- **THEN** the range is saved

#### Scenario: Reversed or too long
- **WHEN** an educator records a range from 17 January to 15 January, or one covering 32 check dates, or a date that doesn't exist such as `2027-02-30`
- **THEN** the server responds with 400 and saves nothing

#### Scenario: Overlapping ranges
- **WHEN** a resident has a range from 15 to 17 January and an educator records one from 17 to 20 January
- **THEN** the server responds with 400 and saves nothing

#### Scenario: Two at the same moment
- **WHEN** two educators record overlapping ranges for the same resident at the same moment
- **THEN** exactly one range is saved and the other request gets 400

### Requirement: Cancelling a range with no past day
Educators and administrators SHALL be able to cancel a range whose first date is the open check's date or later. A cancelled range SHALL stay stored with who cancelled it and when, and SHALL no longer count anywhere.

#### Scenario: Cancel an upcoming range
- **WHEN** a resident has a range from 15 to 17 January and an educator cancels it during the check for 14 January
- **THEN** the range is marked as cancelled with that educator and time, and the check for 15 January shows no excused absence

#### Scenario: Range entered by mistake for tonight
- **WHEN** an educator cancels a range from 14 January to 13 February during the check for 14 January
- **THEN** the range is marked as cancelled and the resident is no longer excused that evening

#### Scenario: Cancel twice
- **WHEN** an educator cancels a range that is already cancelled
- **THEN** nothing changes and no second audit entry is written

### Requirement: Ending a running range early
Educators and administrators SHALL be able to end a range that began before the open check's date and isn't over. Its last date SHALL become the day before the open check, with who ended it and when. Its past days SHALL stay excused, and from the open check on the resident SHALL NOT count as excused. A range that is already over SHALL NOT be changed; the server SHALL answer 409.

#### Scenario: Back early
- **WHEN** a resident has a range from 12 to 15 January and an educator ends it during the check for 14 January
- **THEN** its last date becomes 13 January, the overview no longer lists the resident as excused on 14 January, and the history still shows 12 and 13 January as excused

#### Scenario: Range already over
- **WHEN** an educator tries to end a range from 5 to 6 January during the check for 14 January
- **THEN** the server responds with 409 and the range is unchanged

#### Scenario: Two at the same moment
- **WHEN** two educators end the same range at the same moment
- **THEN** it is ended once with one audit entry, and the other request gets 409

### Requirement: Excused absences never mark
An excused absence SHALL NOT set, change or replace an educator's mark, and SHALL NOT count towards present, absent or "fully checked" in the check.

#### Scenario: Excused resident not yet checked
- **WHEN** a resident inside an excused range has no mark
- **THEN** the resident is still not yet checked, the room isn't fully checked, and the room page still offers the Present and Absent buttons

### Requirement: Absences page for one resident
Each active resident SHALL have an absences page for educators and administrators. It SHALL show the resident's name and room, their current and upcoming ranges that haven't been cancelled with a button to end those that began before the open check and to cancel the others, and the form to record a range. It SHALL contain no script. A resident ID that doesn't exist, or a deactivated resident, SHALL answer 404.

#### Scenario: Page lists ranges
- **WHEN** an educator opens the absences page of a resident with one upcoming and one current range
- **THEN** both are listed with their first and last dates, the upcoming one with a cancel button and the current one with an end button

#### Scenario: Deactivated resident
- **WHEN** an educator opens the absences page of a deactivated resident or posts a range for them
- **THEN** the server responds with 404 and saves nothing

### Requirement: Absence routes refused to residents
Every absence route SHALL be refused with 403 for residents, change nothing, and be recorded as refused access.

#### Scenario: Resident records an absence
- **WHEN** a resident posts a range for themselves or for another resident
- **THEN** the server responds with 403 and saves nothing

### Requirement: Absences recorded in the audit log
Recording a range SHALL write `absence.excused`, cancelling one SHALL write `absence.cancelled`, and ending one early SHALL write `absence.ended`, in the same transaction. Each entry SHALL hold the acting user's account ID as actor, the resident's account ID as target, and the resident ID, the range ID and, for `absence.excused`, the two dates, or for `absence.ended` the new last date, in its details, and no names.

#### Scenario: Range recorded
- **WHEN** an educator records a range from 15 to 17 January
- **THEN** one `absence.excused` entry holds the educator as actor, the resident's account as target, and the resident ID, range ID, `2027-01-15` and `2027-01-17`, and no name

### Requirement: Stored ranges can't be changed or deleted
The database SHALL reject truncating the ranges, SHALL reject deleting them except by the retention and erasure functions, and SHALL reject every update except one: setting the cancellation, or shortening the last date together with who ended the range and when.

#### Scenario: Update rejected
- **WHEN** an SQL UPDATE that changes a range's dates, or a DELETE or TRUNCATE, is run on the ranges table with the application's database connection
- **THEN** the database raises an error and the range is unchanged

#### Scenario: Deleted by retention
- **WHEN** the retention command runs and a range's last date is before the excused absences cut-off
- **THEN** that range is deleted and ranges ending on or after the cut-off stay
