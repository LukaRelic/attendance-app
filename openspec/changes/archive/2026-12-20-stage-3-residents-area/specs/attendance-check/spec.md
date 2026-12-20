# Spec Delta

## ADDED Requirements

### Requirement: Latest self-report shown on the room page
Each resident's row on a room page SHALL show the resident's latest self-report next to the buttons, however old it is, labelled "selbst gemeldet" with the state and time. If the report falls outside the displayed check, it SHALL also show the weekday and date. A resident without a report SHALL show no report.

#### Scenario: Report during tonight's check
- **WHEN** a resident reported "Ich gehe" at 19:30 Vienna time and an educator opens the open check's room page at 20:04
- **THEN** the resident's row shows "selbst gemeldet: außer Haus, 19:30" next to the Present and Absent buttons

#### Scenario: Old report
- **WHEN** a resident's latest report is "Ich gehe" on Monday 11 January at 17:00 and an educator opens the check for 14 January
- **THEN** the row shows the report with "Mo., 11.01." and 17:00

#### Scenario: Report does not mark
- **WHEN** a resident not yet checked has reported "Ich bin zurück"
- **THEN** the resident is still not yet checked, and the row still offers the Present and Absent buttons

### Requirement: Educators still mark every resident themselves
A self-report SHALL NOT set, change or replace an educator's mark, and SHALL NOT count towards present, absent or "fully checked" in the check.

#### Scenario: Room with only reports
- **WHEN** every resident of a room has reported "Ich bin zurück" and none is marked
- **THEN** the overview shows the room as not fully checked and counts every resident as not yet checked

## MODIFIED Requirements

### Requirement: Overview of the check
The overview SHALL list the rooms in order of position number and show for each whether it is fully checked, meaning every current resident has a mark. It SHALL list the residents who are not yet checked, with their room and their latest self-report. It SHALL list absent residents in two groups with their room, first "abwesend, ohne Meldung" and then "abwesend, selbst gemeldet außer Haus". It SHALL show counts of present, absent and not yet checked residents.

#### Scenario: Partly checked
- **WHEN** a room has three residents, two marked present and one not yet checked, and another room has every resident marked
- **THEN** the overview shows the first room as not fully checked with the unchecked resident listed, and the second as fully checked

#### Scenario: Absent residents listed
- **WHEN** a resident is marked absent
- **THEN** the overview lists them as absent with their room

#### Scenario: Absent residents split by report
- **WHEN** resident A is marked absent and has no report, resident B is marked absent and last reported "Ich bin zurück", and resident C is marked absent and last reported "Ich gehe"
- **THEN** A and B are listed under "abwesend, ohne Meldung", C is listed under "abwesend, selbst gemeldet außer Haus" with the report's time, the first group comes before the second, and the absent count is 3

#### Scenario: Unchecked resident with a report
- **WHEN** a resident not yet checked last reported "Ich gehe" at 19:30
- **THEN** their row in the list of residents not yet checked shows "selbst gemeldet: außer Haus, 19:30"
