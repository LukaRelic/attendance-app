# Spec Delta

## ADDED Requirements

### Requirement: Daily retention run on staging
On the staging server, a timer SHALL run the retention command once a day with only the retention role's connection, record its exit code, and a non-zero exit code SHALL lead to a warning through monitoring.

#### Scenario: Placeholder periods on staging
- **WHEN** the timer runs on staging with `DEPLOYMENT=staging` and `RETENTION_ALLOW_PLACEHOLDER=true`
- **THEN** retention deletes what is older than the placeholder periods and records exit code 0

#### Scenario: Failed run
- **WHEN** a daily run exits with code 1
- **THEN** the next monitoring run reports the retention check as failed
