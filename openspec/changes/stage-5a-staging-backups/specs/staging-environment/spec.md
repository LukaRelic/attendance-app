# Spec Delta

## Purpose

Separates the staging environment from production with one setting, so that what is only safe with invented data is switched on in staging and nowhere else.

## ADDED Requirements

### Requirement: Deployment setting
The application and every command SHALL read `DEPLOYMENT`, which is `staging` or `production`. Unset SHALL mean `production`. Any other value SHALL stop the application or command with an error naming the variable. `DEPLOYMENT` SHALL be independent of `NODE_ENV`, so staging runs with `NODE_ENV=production`.

#### Scenario: Unset
- **WHEN** the application starts without `DEPLOYMENT`
- **THEN** it behaves as production: no banner, no `noindex`, no `robots.txt`, seed and placeholder periods refused

#### Scenario: Invalid value
- **WHEN** the application starts with `DEPLOYMENT=test`
- **THEN** it doesn't start and the error names `DEPLOYMENT`

### Requirement: Staging banner on every page
With `DEPLOYMENT=staging`, every HTML page, including the login page and error pages, SHALL show the banner "Testsystem, nur erfundene Daten" at the top. Without it, no page SHALL show the banner.

#### Scenario: Login page on staging
- **WHEN** someone opens `/login` on staging
- **THEN** the page shows "Testsystem, nur erfundene Daten" above the form

#### Scenario: Production
- **WHEN** someone opens `/login` with `DEPLOYMENT` unset
- **THEN** the page doesn't contain the banner text

### Requirement: Staging not indexed
With `DEPLOYMENT=staging`, every response SHALL carry `X-Robots-Tag: noindex, nofollow`, and `GET /robots.txt` SHALL answer `User-agent: *` and `Disallow: /` as plain text without login. Without it, neither the header nor `/robots.txt` SHALL exist.

#### Scenario: Staging
- **WHEN** a crawler requests `/robots.txt` and `/login` on staging
- **THEN** `/robots.txt` disallows everything and both responses carry `X-Robots-Tag: noindex, nofollow`

#### Scenario: Production
- **WHEN** someone requests `/robots.txt` with `DEPLOYMENT` unset
- **THEN** the answer is 404 and no response carries `X-Robots-Tag`

### Requirement: Seed command only on an empty staging database
`npm run seed:staging` SHALL run only with `DEPLOYMENT=staging` and only when the `users` table is empty. Otherwise it SHALL change nothing and exit with a non-zero code and a message saying why.

#### Scenario: Production
- **WHEN** the command runs with `DEPLOYMENT` unset or `production`
- **THEN** it creates nothing, says it runs only on staging, and exits with code 1

#### Scenario: Users exist
- **WHEN** the command runs on staging and one account exists
- **THEN** it creates nothing, says the database isn't empty, and exits with code 1

### Requirement: Seed contents
On an empty staging database, the seed command SHALL create invented rooms, residents with resident accounts, educators, one administrator and marks for the three most recent closed checks, and SHALL print each account's username and temporary password once. It SHALL use no real names.

#### Scenario: Empty staging database
- **WHEN** the command runs on an empty staging database
- **THEN** rooms, residents, two educators, one administrator and past marks exist, every account must change its temporary password at first login, and each temporary password appears once in the output and nowhere in the database or the audit log
