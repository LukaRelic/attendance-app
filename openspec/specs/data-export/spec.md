# data-export Specification

## Purpose

Lets an administrator download the data stored about one person as a single JSON file, to answer an access request, without revealing other people's data or secrets.

## Requirements

### Requirement: Administrators export one account
An administrator SHALL be able to export the data of any account that hasn't been erased, active or deactivated, with a button on the account list and on the erasure page. The server SHALL answer with one JSON file named `auskunft-<YYYY-MM-DD>.json`, using the Vienna date of the request, as an attachment.

#### Scenario: Export a resident
- **WHEN** an administrator exports resident `lina.beispiel` on 14 March 2027
- **THEN** the browser receives `auskunft-2027-03-14.json` with Lina's account, resident record, marks, corrections, reports, excused absences and audit entries

#### Scenario: Unknown or erased account
- **WHEN** an administrator exports an unknown ID, an ID that isn't a UUID or an erased staff placeholder
- **THEN** the server responds with 404 and writes no `account.exported` entry

### Requirement: Export holds everything still stored
An export SHALL contain every row about the person that is still stored, including rows past their period that the retention command hasn't deleted yet, because it answers what is held.

#### Scenario: Expired report not yet deleted
- **WHEN** Lina has a report older than the reports period and the retention command hasn't run
- **THEN** her export contains that report

### Requirement: Export never stored
The file SHALL be built in memory and SHALL never be written to disk or logged. The response SHALL carry `Cache-Control: no-store`.

#### Scenario: Response headers
- **WHEN** an administrator exports an account
- **THEN** the response has `Cache-Control: no-store`, `Content-Disposition: attachment` and a JSON content type, and no log line contains its content

### Requirement: Every export recorded
Every export SHALL write one `account.exported` entry with the administrator as actor and the account as target and no other details. If the entry can't be written, no file SHALL be sent.

#### Scenario: Two exports
- **WHEN** an administrator exports the same account twice
- **THEN** there are two `account.exported` entries

### Requirement: No secrets in an export
An export SHALL NOT contain a password hash, a temporary password's state, a session, a CSRF token or a known device.

#### Scenario: Exported file
- **WHEN** an administrator exports an account that is logged in on two devices
- **THEN** the file contains no hash, session, token or device data

### Requirement: Resident export without staff identities
A resident's export SHALL show each mark with "von Erzieher/in bestätigt" and each self-report with "selbst gemeldet". It SHALL contain no staff username or staff account ID, and no data of any other resident.

#### Scenario: Resident with marks and reports
- **WHEN** educator `erik.betreuer` marked Lina present and Lina reported "Ich gehe", and resident `max.muster` lives in the same room
- **THEN** Lina's export shows the mark with "von Erzieher/in bestätigt", the report with "selbst gemeldet", and contains neither `erik.betreuer`, Erik's ID, nor any name, username or ID of Max

### Requirement: Staff export without residents
A staff export SHALL list the person's own account and their own actions: marks set, corrections made and excused absences recorded, cancelled or ended. It SHALL contain no resident name, username or ID.

#### Scenario: Educator export
- **WHEN** an administrator exports educator `erik.betreuer` who marked two residents and corrected one mark
- **THEN** the file lists two marks and one correction with dates, states and times, and no resident's name, username or ID

### Requirement: Audit entries reduced in an export
An export SHALL list the audit entries in which the person is actor or target only as action, time and "selbst" (actor) or "betroffen" (target), without other IDs or details.

#### Scenario: Reset by an administrator
- **WHEN** an administrator reset Lina's password and Lina then logged in
- **THEN** Lina's export lists `password.reset` as "betroffen" and `login.succeeded` as "selbst", without the administrator's ID

### Requirement: Export only for administrators
The export route SHALL be open to administrators only. Educators and residents SHALL get 403, receive no file, and the refusal SHALL be recorded as refused access.

#### Scenario: Educator or resident exports
- **WHEN** an educator or a resident posts to the export route of any account, including their own
- **THEN** the server responds with 403 and sends no file and writes no `account.exported` entry
