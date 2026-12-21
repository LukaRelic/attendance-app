# Spec Delta

## Purpose

Keeps the server's logs small and short-lived, and free of the personal data and secrets of the people who use the application.

## ADDED Requirements

### Requirement: Container logs rotate by size
Every service in `compose.yaml` SHALL write its log with the `json-file` driver limited to 10 MB per file and 3 files.

#### Scenario: Compose file
- **WHEN** `compose.yaml` is read
- **THEN** every service, including one-off services, has these log limits

### Requirement: Journal kept for 14 days
The server's system journal SHALL delete entries older than 14 days and use at most 500 MB.

#### Scenario: Journal setting
- **WHEN** the setting from the guide is installed and `journalctl --header` is read
- **THEN** the journal keeps no entry older than 14 days

### Requirement: Caddy logs only errors
Caddy SHALL write no access log, and its own log SHALL contain only messages of level error or higher.

#### Scenario: Normal requests
- **WHEN** a person logs in through Caddy and uses the app
- **THEN** Caddy's log has no new line

### Requirement: No personal data in application logs
The application's log SHALL contain no name, username, password, temporary password, session token, CSRF token or IP address, also not for failed requests or refused input.

#### Scenario: Login, failed login and duplicate username
- **WHEN** a person logs in behind a proxy with a forwarded address, another login fails with a wrong password, and an administrator tries to create an account with a username that exists
- **THEN** the captured log contains none of the usernames, passwords, tokens, the forwarded address or the client address
