# presence-reports Specification

## Purpose

Lets residents record that they have left the building and that they have returned, and see their own current status and recent reports. A resident's own report is always shown as self-reported and never counts as verified presence.

## Requirements

### Requirement: Residents' area only for residents
`GET /me` and `POST /me/report` SHALL be open to residents only. Administrators and educators SHALL get 403, nothing SHALL change, and the refusal SHALL be recorded as refused access.

#### Scenario: Educator opens the residents' page
- **WHEN** an educator requests `GET /me` or posts to `/me/report`
- **THEN** the server responds with 403, no report is stored and `access.denied` is recorded

#### Scenario: Administrator posts a report
- **WHEN** an administrator posts to `/me/report`
- **THEN** the server responds with 403 and no report is stored

### Requirement: Resident taken from the session
The server SHALL take the resident from the logged-in session for every residents' route. It SHALL ignore any resident ID, user ID, time or other extra field in the request.

#### Scenario: Forged resident field
- **WHEN** resident A posts "Ich gehe" with a `residentId` and a `userId` field naming resident B
- **THEN** a report is stored for resident A only, and resident B's reports and page are unchanged

#### Scenario: Forged time
- **WHEN** a report request carries a `reportedAt` field
- **THEN** the report records the server's time

### Requirement: Two report states
A report SHALL record exactly one of two states: left the building ("Ich gehe") or returned ("Ich bin zurück"). Any other state SHALL be refused with 400 and nothing SHALL be stored. A report SHALL store only the resident, the state and the server's time.

#### Scenario: Unknown state
- **WHEN** a resident posts a report with the state `present`, an empty state or no state
- **THEN** the server responds with 400 and no report is stored

#### Scenario: Free text ignored
- **WHEN** a report request carries an extra text field
- **THEN** the text is not stored anywhere

### Requirement: Reports are append-only
Reports SHALL be stored in their own table. The application SHALL NOT change or delete them. The database SHALL reject updates and truncation of that table, and SHALL reject deletes except by the retention and erasure functions.

#### Scenario: Update rejected
- **WHEN** an SQL UPDATE, DELETE or TRUNCATE is run on the reports table with the application's database connection
- **THEN** the database raises an error and the reports are unchanged

#### Scenario: Deleted by retention
- **WHEN** the retention command runs with a reports period of 30 days
- **THEN** reports older than the cut-off are deleted and the others stay

### Requirement: Reports never change marks
A report SHALL NOT write, change or delete any educator's attendance mark, and SHALL NOT count as present or absent in the check.

#### Scenario: Report at the same moment as a mark
- **WHEN** a resident posts "Ich gehe" and an educator marks that resident present at the same moment
- **THEN** both are saved, the mark keeps the educator's state, version and time, and the check counts the resident as present

### Requirement: Repeating the current state changes nothing
A report for the state that the resident's latest report already has SHALL store nothing and SHALL redirect back to the residents' page like a successful report. This SHALL hold for requests that arrive at the same moment.

#### Scenario: Two quick taps
- **WHEN** a resident whose latest report is "zurück" taps "Ich gehe" twice at the same moment
- **THEN** exactly one new report is stored, and both requests are answered with a redirect to `/me`

### Requirement: Reports belong to no check
Reports SHALL NOT belong to a check date and SHALL NOT be affected by the 06:00 change. Residents SHALL be able to report at any time, including during the 8 p.m. check.

#### Scenario: Report across midnight and 06:00
- **WHEN** a resident reports "Ich gehe" at 23:50 and "Ich bin zurück" at 06:10 Vienna time the next morning
- **THEN** both reports are stored with their times, and the page at 06:15 shows "zurück im Haus, selbst gemeldet" with 06:10

### Requirement: Rate limit on reports
A resident SHALL be able to store at most 30 reports within any hour. A further state change SHALL be refused with 429 and a German message, and SHALL store nothing. Repeats of the current state SHALL NOT count.

#### Scenario: 31st change within an hour
- **WHEN** a resident alternates between "Ich gehe" and "Ich bin zurück" 31 times within one hour
- **THEN** 30 reports are stored, the 31st request gets 429, and one `presence.rate_limited` entry is recorded

#### Scenario: Limit passes
- **WHEN** an hour has passed since the oldest of those 30 reports
- **THEN** the next state change is stored

### Requirement: Current status on the residents' page
Before the first report, the page SHALL show "Noch keine Meldung". After that it SHALL show whichever is newer, the latest report or the open check's educator mark, with the time and the label "selbst gemeldet" or "von Erzieher/in bestätigt". It SHALL never show the educator's name. A report before the reports cut-off SHALL count as no report.

#### Scenario: No report yet
- **WHEN** a resident who has never reported opens `/me`
- **THEN** the page shows "Noch keine Meldung" and the buttons "Ich gehe" and "Ich bin zurück"

#### Scenario: Report newer than mark
- **WHEN** an educator marked the resident present at 20:04 and the resident reported "Ich gehe" at 20:30
- **THEN** the page shows "außer Haus", "selbst gemeldet" and 20:30, and not "von Erzieher/in bestätigt"

#### Scenario: Mark newer than report
- **WHEN** the resident reported "Ich bin zurück" at 19:50 and an educator marked them present at 20:04
- **THEN** the page shows "anwesend", "von Erzieher/in bestätigt" and 20:04, and no educator username

#### Scenario: Yesterday's mark not shown after 06:00
- **WHEN** an educator marked the resident present at 20:04, the resident reported "Ich gehe" at 18:00 before that, and the resident opens `/me` at 06:00 Vienna time the next morning
- **THEN** the page shows the 18:00 report as "selbst gemeldet" and not the mark from the closed check

#### Scenario: Only report past its period
- **WHEN** a resident's only report is older than the reports period and no mark exists tonight
- **THEN** the page shows "Noch keine Meldung"

### Requirement: Own report never shown as verified
A resident's own report SHALL always be labelled "selbst gemeldet" wherever it is shown. It SHALL never be shown as present or as verified by an educator.

#### Scenario: Return reported
- **WHEN** a resident reports "Ich bin zurück" and no newer mark exists
- **THEN** the page shows "zurück im Haus" with "selbst gemeldet", and does not show "anwesend" or "von Erzieher/in bestätigt"

### Requirement: Own history of the last 7 days
The page SHALL list the resident's own reports from today and the previous 6 calendar days in Vienna time, newest first, each with weekday, date, time and state, but only those on or after the reports cut-off. Older reports SHALL NOT be shown. The page SHALL NOT delete them; only the retention command does.

#### Scenario: 7-day boundary
- **WHEN** a resident opens `/me` on 15 March and has reports at 00:00 Vienna time on 9 March and at 23:59 on 8 March
- **THEN** the list shows the 9 March report and not the 8 March one, and both reports are still in the database

#### Scenario: Reports period shorter than 7 days
- **WHEN** the reports period is 3 days, the resident opens `/me` at 20:00 on 15 March, and has reports at 05:59 and 06:00 Vienna time on 12 March
- **THEN** the list shows the 06:00 report and not the 05:59 one, and both are still in the database

#### Scenario: Only own reports
- **WHEN** residents A and B have both reported and A opens `/me`
- **THEN** the page shows only A's reports and no name, room or report of B

### Requirement: Usable on a phone without JavaScript
The residents' page SHALL contain no script, each button SHALL be part of a form that posts to the server, the page SHALL have no horizontal scrolling at 390 by 844 CSS pixels, and each button SHALL be at least 44 by 44 CSS pixels.

#### Scenario: Phone
- **WHEN** a resident opens `/me` and taps "Ich gehe" in a browser 390 by 844 CSS pixels
- **THEN** the page has no horizontal scrolling, both buttons are at least 44 by 44 CSS pixels, and after the tap the page shows the new report
