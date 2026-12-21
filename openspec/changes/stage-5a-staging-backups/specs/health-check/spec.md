# Spec Delta

## Purpose

Lets the deployment script, the container runtime and monitoring see whether the application can reach its database, without revealing anything else.

## ADDED Requirements

### Requirement: Health endpoint
`GET /healthz` SHALL need no login, run `SELECT 1` with a time limit of 2 seconds, and answer `200` with the body `ok` when it succeeds, otherwise `503` with an empty body. The answer SHALL contain no version, error or other detail, and SHALL be marked `Cache-Control: no-store`.

#### Scenario: Database reachable
- **WHEN** the database answers
- **THEN** `/healthz` answers 200 with exactly `ok`

#### Scenario: Database down or slow
- **WHEN** the database is unreachable or doesn't answer within 2 seconds
- **THEN** `/healthz` answers 503 with an empty body within 3 seconds, and the body contains no error text

### Requirement: Health checks not logged
Requests to `/healthz` SHALL write no application log line and no audit entry, whether they succeed or fail.

#### Scenario: Repeated checks
- **WHEN** `/healthz` is requested ten times, once while the database is down
- **THEN** the captured application log has no new line and the audit log no new entry
