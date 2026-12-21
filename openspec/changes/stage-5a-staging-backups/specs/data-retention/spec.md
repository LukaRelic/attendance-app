# Spec Delta

## MODIFIED Requirements

### Requirement: Invalid periods refused
The retention functions SHALL refuse to work, and change nothing, when a kind's period is missing, zero or negative, or when it is a placeholder and placeholders aren't allowed. Placeholders SHALL be allowed only when `RETENTION_ALLOW_PLACEHOLDER` is `true` and `DEPLOYMENT` is `staging`. Unset, `RETENTION_ALLOW_PLACEHOLDER` SHALL mean `false`. `true` without `DEPLOYMENT=staging` SHALL stop the command before it changes anything.

#### Scenario: Missing, zero or negative period
- **WHEN** the reports period is missing, 0 or -5 and the retention command runs
- **THEN** it stops with a non-zero exit code at that kind and that kind's data is unchanged

#### Scenario: Placeholder in production mode
- **WHEN** the periods are placeholders and the command runs without `RETENTION_ALLOW_PLACEHOLDER`
- **THEN** it deletes nothing and exits with a non-zero code and a message that the periods are placeholders

#### Scenario: Placeholder allowed
- **WHEN** the same command runs with `RETENTION_ALLOW_PLACEHOLDER=true` and `DEPLOYMENT=staging`
- **THEN** it deletes what is older than the placeholder periods

#### Scenario: Placeholder flag outside staging
- **WHEN** the command runs with `RETENTION_ALLOW_PLACEHOLDER=true` and `DEPLOYMENT` unset or `production`
- **THEN** it deletes nothing, says that placeholders are allowed only on staging, and exits with code 1
