# Spec Delta

## Purpose

Describes how the application is packaged, reached over HTTPS behind an access barrier, given its secrets, and deployed and rolled back on the staging server.

## ADDED Requirements

### Requirement: Minimal container image
The application image SHALL be built from base images pinned by digest, install only production dependencies with `npm ci --omit=dev`, contain only `src/`, `migrations/` and the package files of the repository, and run as a non-root user on a read-only file system.

#### Scenario: Image contents
- **WHEN** the image is built
- **THEN** it contains no test, documentation, `.env`, `.git` or `ops/` file and no development dependency, and its process runs with a user ID other than 0

### Requirement: Database and app not published
In `compose.yaml`, only Caddy SHALL publish ports (80 and 443). PostgreSQL and the app SHALL publish none, and PostgreSQL SHALL be only on a network without outside access. PostgreSQL SHALL run with `log_error_verbosity = terse`, `log_statement = none` and `log_min_error_statement = panic`.

#### Scenario: Ports
- **WHEN** the Compose file is read
- **THEN** Caddy is the only service with `ports`, and the `postgres` service is attached only to the internal network

### Requirement: HTTPS through Caddy
Caddy SHALL obtain certificates from Let's Encrypt automatically, redirect HTTP to HTTPS, forward requests to the app, write no access log, and pass no `Authorization` header to the app.

#### Scenario: Plain HTTP
- **WHEN** someone requests `http://staging.<domain>/login`
- **THEN** Caddy redirects to `https://staging.<domain>/login`

### Requirement: Real client address only
Caddy SHALL replace any incoming `X-Forwarded-For` with the address the request came from, and the app SHALL trust exactly one proxy (`TRUST_PROXY=1`), so the login rate limit counts the real address.

#### Scenario: Forged forwarded address on staging
- **WHEN** the proxy check sends failed logins through Caddy, each with a different forged `X-Forwarded-For`, until the address limit is reached
- **THEN** the next login from the same machine with a new forged address and a new username gets 429

### Requirement: Access barrier
Every path except `/healthz` SHALL require a name and password at Caddy, checked against bcrypt hashes in a file on the server outside the repository, one entry per person.

#### Scenario: Without credentials
- **WHEN** someone requests `/login` without credentials
- **THEN** Caddy answers 401 and the app sees no request

#### Scenario: Health check
- **WHEN** someone requests `/healthz` without credentials
- **THEN** the request reaches the app

### Requirement: Secrets only in files on the server
Each service SHALL receive only the secrets it needs, from its own file under `/etc/attendance/` owned by root with mode 600. No secret SHALL be in the image, the repository, a Compose file or a log.

#### Scenario: Compose file
- **WHEN** `compose.yaml` and the image are searched for connection strings, passwords and keys
- **THEN** none is found, and each service names only its own file under `/etc/attendance/`

### Requirement: Deploy only checked commits of main
`./deploy <commit>` SHALL refuse to deploy unless GitHub's public API shows the commit on `main` and its `check` run as successful, and unless the server is set up as staging.

#### Scenario: Commit not on main
- **WHEN** the owner runs `./deploy` with a commit of another branch
- **THEN** it stops before any backup or build with a message that the commit isn't on `main`

#### Scenario: CI failed or pending
- **WHEN** the commit's `check` run failed or hasn't finished
- **THEN** it stops before any backup or build and says so

### Requirement: Deploy stops at the first failed step
After the checks, `./deploy` SHALL take a backup, build the image, run migrations as `attendance_owner`, start the app and wait for `/healthz` to answer 200, in that order. It SHALL stop at the first failed step, name it, and point to `./rollback`.

#### Scenario: Migration fails
- **WHEN** a migration fails during a deploy
- **THEN** the script names the migration step, doesn't start the new image and exits with a non-zero code

### Requirement: Rollback
`./rollback` SHALL stop the app, restore the database from the last pre-deploy backup, re-apply erasures made since that backup, and start the previously deployed image. It SHALL refuse when there is no previous deployment or no pre-deploy backup.

#### Scenario: Roll back after a deploy
- **WHEN** a deploy succeeded, an account was erased, and the owner runs `./rollback`
- **THEN** the previous image runs on the database as it was before the deploy, and the erased account is erased again
