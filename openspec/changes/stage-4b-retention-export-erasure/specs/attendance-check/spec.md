# Spec Delta

## MODIFIED Requirements

### Requirement: Corrections recorded in the audit log
Every correction SHALL write an audit entry in the same transaction, with the correcting educator as actor, the time, the resident's account as target, and only the resident's internal ID, the check date and the reason code in its details. The old and new states and the earlier educator are stored in the corrections table, not in the entry. First marks SHALL NOT be audited; the mark itself records who set it and when. Entries written before this change SHALL stay unchanged.

#### Scenario: Correction entry
- **WHEN** an educator corrects a mark from absent to present
- **THEN** one `attendance.corrected` entry holds the educator's account ID as actor, the resident's account ID as target, and details with exactly the resident ID, the date and the reason code, and no state, no previous educator and no names

#### Scenario: Old entries kept
- **WHEN** the migrations of this change run on a database with older `attendance.corrected` entries holding states
- **THEN** those entries are unchanged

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
