# Spec Delta

## ADDED Requirements

### Requirement: Deactivated accounts can't log in
A login to a deactivated account SHALL fail with the same status and message as a wrong password, also with the correct password, and SHALL start no session. It SHALL count towards the login rate limits like any failed login.

#### Scenario: Correct password, deactivated account
- **WHEN** a deactivated educator submits their correct username and password
- **THEN** the response has the same status and message as a wrong password, no session starts, and a `login.failed` entry is written

### Requirement: Sessions of deactivated accounts stop working
The server SHALL treat a session as invalid as soon as its account is deactivated, even if the session row still exists.

#### Scenario: Leftover session
- **WHEN** an account is marked deactivated directly in the database while its session row is kept
- **THEN** the next page request with that session is sent to the login page, and any other request gets 401
