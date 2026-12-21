# Spec Delta

## MODIFIED Requirements

### Requirement: Stored ranges can't be changed or deleted
The database SHALL reject truncating the ranges, SHALL reject deleting them except by the retention and erasure functions, and SHALL reject every update except one: setting the cancellation, or shortening the last date together with who ended the range and when.

#### Scenario: Update rejected
- **WHEN** an SQL UPDATE that changes a range's dates, or a DELETE or TRUNCATE, is run on the ranges table with the application's database connection
- **THEN** the database raises an error and the range is unchanged

#### Scenario: Deleted by retention
- **WHEN** the retention command runs and a range's last date is before the excused absences cut-off
- **THEN** that range is deleted and ranges ending on or after the cut-off stay
