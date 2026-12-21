# Spec Delta

## MODIFIED Requirements

### Requirement: Reports are append-only
Reports SHALL be stored in their own table. The application SHALL NOT change or delete them. The database SHALL reject updates and truncation of that table, and SHALL reject deletes except by the retention and erasure functions.

#### Scenario: Update rejected
- **WHEN** an SQL UPDATE, DELETE or TRUNCATE is run on the reports table with the application's database connection
- **THEN** the database raises an error and the reports are unchanged

#### Scenario: Deleted by retention
- **WHEN** the retention command runs with a reports period of 30 days
- **THEN** reports older than the cut-off are deleted and the others stay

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
