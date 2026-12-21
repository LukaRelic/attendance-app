# Spec Delta

## MODIFIED Requirements

### Requirement: Append-only
Audit entries SHALL NOT be changed or deleted by the application. The database SHALL reject updates and truncation of the audit table, and SHALL reject deletes except by the retention function after the audit period has passed.

#### Scenario: Update rejected
- **WHEN** an SQL UPDATE, DELETE or TRUNCATE is run on the audit table with the application's database connection
- **THEN** the database raises an error and the entry is unchanged

#### Scenario: Deleted after the audit period
- **WHEN** the retention command runs with an audit period of 365 days
- **THEN** entries older than the cut-off are deleted, newer ones stay, and one `retention.purged` entry for the audit log is written after the deletion

## ADDED Requirements

### Requirement: Retention, export and erasure recorded
The server SHALL record `retention.purged` for each kind a retention run completes, `account.exported` for each export and `account.erased` for each erasure, in the same transaction as the action. The actor label `cli:retention` SHALL be allowed for entries written by the retention command. These entries SHALL hold only IDs, the role, the kind, the cut-off and a count.

#### Scenario: Retention entry
- **WHEN** a retention run deletes 12 expired reports
- **THEN** one `retention.purged` entry has no actor account, the actor label `cli:retention`, and only the kind `reports`, the cut-off and the count 12 in its details

#### Scenario: Export and erasure entries
- **WHEN** an administrator exports and then erases a deactivated resident
- **THEN** one `account.exported` and one `account.erased` entry hold the administrator's account ID as actor and the resident's account ID as target, and no name or username
