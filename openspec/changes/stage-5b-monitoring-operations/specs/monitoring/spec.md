# Spec Delta

## Purpose

Warns the owner by email when the staging server, its certificate, its backups, retention or the restore test stop working, without sending personal data to the outside service that sends the warnings.

## ADDED Requirements

### Requirement: Checks every 15 minutes
Every 15 minutes, the server SHALL run six checks: `/healthz` through the public address, free disk space, days left on the certificate, the age of the newest successful backup, the last retention run, and the last weekly restore test, each against the thresholds in the design.

#### Scenario: Everything healthy
- **WHEN** the app answers `ok`, the disk has enough space, the certificate has 60 days left, the backup ran 3 hours ago, and retention and the restore test last succeeded
- **THEN** all six checks report success

#### Scenario: Backup too old
- **WHEN** the last successful backup finished 27 hours ago
- **THEN** the backup check reports failure and the other checks are unaffected

### Requirement: Pings carry only name and result
For each check, the server SHALL send one ping to the check service, addressed by the check's name, as success or failure. A ping SHALL carry no body, no count, no message, and no personal data.

#### Scenario: Failed check
- **WHEN** the retention check fails
- **THEN** the check service receives one failure ping for `retention` with an empty body, and nothing else about the run

### Requirement: Warning on failure or silence
The check service SHALL send an email warning when a check reports failure and when a check gets no ping within its period and grace time, so that a server that is down also leads to a warning.

#### Scenario: Server down
- **WHEN** the server is switched off for 30 minutes
- **THEN** the owner receives a warning email for the missing pings

### Requirement: A job that never ran fails its check
A check based on a job's status SHALL report failure when the job has no recorded run, and SHALL say so on the server's output.

#### Scenario: Fresh server
- **WHEN** the monitoring runs before the first backup
- **THEN** the backup check reports failure

### Requirement: Ping key kept on the server
The address that identifies the owner's checks at the check service SHALL be read from a file under `/etc/attendance/` owned by root with mode 600, and SHALL not appear in the repository, in Compose files or in any output.

#### Scenario: Monitoring output
- **WHEN** the monitoring runs and a ping fails to send
- **THEN** its output names the check and the problem, and doesn't contain the ping key
