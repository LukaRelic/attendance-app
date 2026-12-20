# authentication Specification

## Purpose

Defines how users prove who they are, how their sessions are kept safe, how temporary passwords work, and how requests are protected against guessing and cross-site forgery.

## Requirements

### Requirement: Login with username and password
Users SHALL log in with their username and password. A failed login SHALL show the same message whether the username is unknown, the password is wrong or the temporary password has expired or been used, and SHALL take about as long in each case.

#### Scenario: Successful login
- **WHEN** a user submits a correct username and password
- **THEN** a session starts and the user is sent to the start page

#### Scenario: Unknown username and wrong password look the same
- **WHEN** a visitor submits an unknown username, and separately a known username with a wrong password
- **THEN** both responses have the same status and the same message, and neither says which part was wrong

#### Scenario: Oversized input refused
- **WHEN** a login request has a username longer than 64 characters or a password longer than 128 characters
- **THEN** the server refuses it with a validation error without computing a password hash

### Requirement: Argon2id password hashes
Passwords and temporary passwords SHALL be stored only as Argon2id hashes with at least 19 MiB of memory, 2 iterations and parallelism 1, each with its own random salt.

#### Scenario: Hash format
- **WHEN** a password is stored
- **THEN** the stored value is an Argon2id hash string with memory of at least 19456 KiB and at least 2 iterations

### Requirement: New session on every login
Every successful login SHALL start a new session with a new random identifier and SHALL end any session identifier the browser sent with the request, so a session identifier planted before login is never used after it.

#### Scenario: Session fixation
- **WHEN** a browser sends a session cookie from before login and then logs in successfully
- **THEN** the response sets a different session identifier, and the old identifier no longer grants access

### Requirement: Session cookie and lifetime
The session cookie SHALL be HttpOnly, SameSite=Strict and Secure outside local development and tests. The server SHALL store only a hash of the session identifier. Sessions SHALL end after 30 minutes without a request, and after 12 hours in any case.

#### Scenario: Idle timeout
- **WHEN** 30 minutes pass without a request from a logged-in user
- **THEN** the next request is sent to the login page

#### Scenario: Absolute timeout
- **WHEN** 12 hours have passed since login, even with regular requests
- **THEN** the next request is sent to the login page

### Requirement: Logout
Logging out SHALL end the session on the server and clear the cookie.

#### Scenario: Logout
- **WHEN** a logged-in user logs out
- **THEN** the session identifier no longer grants access, even if sent again

### Requirement: Rate limits on login
The server SHALL refuse login attempts without checking the password once there have been 10 failed attempts for one username, or 100 failed attempts from one IP address, within the last 15 minutes. Refusals SHALL use status 429 and a German message.

#### Scenario: Too many failures for one username
- **WHEN** a username has had 10 failed logins in 15 minutes and an 11th attempt arrives with the correct password
- **THEN** the server responds with 429 and does not start a session

#### Scenario: Limit expires
- **WHEN** 15 minutes have passed since the failures that triggered the limit
- **THEN** a login with the correct password succeeds

### Requirement: Temporary passwords
A temporary password SHALL be generated randomly with at least 80 bits of entropy, SHALL expire 24 hours after it was issued, and SHALL work for one successful login only.

#### Scenario: Expired temporary password
- **WHEN** a user logs in with a temporary password issued more than 24 hours ago
- **THEN** the login fails with the generic failure message

#### Scenario: Temporary password used twice
- **WHEN** a user has logged in once with a temporary password and later tries it again
- **THEN** the second login fails with the generic failure message

### Requirement: Forced password change
After a login with a temporary password, the server SHALL allow only showing and submitting the change-password form and logging out, until a new password is set. This session SHALL end after 15 minutes.

#### Scenario: Other pages blocked
- **WHEN** a user logged in with a temporary password requests any other page
- **THEN** a page request is redirected to the change-password form, and any other request is refused with 403

#### Scenario: Password changed
- **WHEN** the user sets a valid new password
- **THEN** the temporary password no longer works, the new one does, and the user can use the application normally

### Requirement: Changing one's own password
A logged-in user SHALL be able to change their own password by giving the current one, except in the forced change. A new password SHALL have 12 to 128 characters and differ from the username. A change SHALL start a new session and end all other sessions of that user.

#### Scenario: Wrong current password
- **WHEN** a user changes their password and gives a wrong current password
- **THEN** the password is unchanged and the form shows an error

#### Scenario: Weak password refused
- **WHEN** a user chooses a new password of 11 characters, or one equal to their username
- **THEN** the password is unchanged and the form shows the rule that was broken

#### Scenario: Other sessions ended
- **WHEN** a user logged in on two devices changes the password on one
- **THEN** the other device's session stops working and the device that made the change stays logged in with a new session identifier

### Requirement: CSRF protection
Every request that changes state SHALL carry a valid CSRF token tied to the session, or before login to a separate cookie, and SHALL come from the application's own origin when the browser sends an Origin header. Other requests SHALL be refused with 403.

#### Scenario: Missing token
- **WHEN** a logged-in user's browser sends a POST without a CSRF token, or with a token from another session
- **THEN** the server responds with 403 and changes nothing

#### Scenario: Foreign origin
- **WHEN** a POST arrives with an Origin header of another site
- **THEN** the server responds with 403 and changes nothing

#### Scenario: Login form protected
- **WHEN** a login POST arrives without the token from the login form
- **THEN** the server responds with 403 and does not check the password

### Requirement: Security headers
Every response SHALL set a Content-Security-Policy that allows no scripts and only same-origin styles and forms, forbid framing, set `X-Content-Type-Options: nosniff` and `Referrer-Policy: no-referrer`. Pages for logged-in users SHALL be marked `Cache-Control: no-store`.

#### Scenario: Headers present
- **WHEN** any page is requested
- **THEN** the response carries these headers

### Requirement: No secrets in logs or error pages
Application logs and error responses SHALL NOT contain usernames, passwords, temporary passwords, session identifiers, CSRF tokens, cookies or request bodies. Error pages SHALL NOT show stack traces.

#### Scenario: Logs after login and reset
- **WHEN** a user logs in, an educator resets a resident's password, and a request fails with a server error
- **THEN** the captured application log contains none of the usernames, passwords, temporary passwords, cookies or tokens involved, and the error page shows a generic German message
