# Attendance app

A web application that replaces paper attendance lists in a residential facility for students. The current version provides a project foundation and placeholder page.

## Setup

Use Node.js 24 or later and install the locked dependencies:

```sh
npm ci
```

Start PostgreSQL 17 in Docker for local development and tests:

```sh
export POSTGRES_USER=attendance
export POSTGRES_PASSWORD=attendance-dev
docker run --name attendance-postgres \
  -e POSTGRES_USER \
  -e POSTGRES_PASSWORD \
  -e POSTGRES_DB=attendance \
  -p 127.0.0.1:5432:5432 \
  -d postgres:17
```

Set the connection string, run the migrations, then run all checks. The same database is used by database tests; each test helper creates and drops its own isolated schema.

```sh
export DATABASE_URL="postgres://${POSTGRES_USER}:${POSTGRES_PASSWORD}@localhost:5432/attendance"
export NODE_ENV=development
npm run migrate
npm run check
```

## First administrator

On the server, run the command by hand in an interactive terminal, never from a deploy script or CI:

```sh
npm run create-admin -- <username>
```

The temporary password is printed once. Change it at first login within 24 hours; it expires after that.

If an administrator can no longer log in (a forgotten password, or a temporary password that expired), run this on the server, also by hand in an interactive terminal:

```sh
npm run recover-admin -- <username>
```

It works only for active administrator accounts; another administrator has to reactivate a deactivated one first. It prints a new temporary password once, ends that account's sessions and records `password.reset` with the actor `cli:recover-admin` in the audit log.

## Set up rooms and residents

Sign in as an administrator and open **Zimmer und Bewohner** (`/rooms`) to add rooms with unique names and position numbers. The position determines the order used by the attendance check. Use **Bewohnerkonto anlegen** (`/residents/new`) to create a resident's account and record together, choose the resident's room, and give the temporary password to the resident to change at first login. Use this form for resident accounts so each account has a resident record and appears in the check. The general account form creates administrator and educator accounts only.

Only administrators can reset another account's password; users change their own password after logging in.

On the account list (`/accounts`), administrators deactivate and reactivate other accounts and change roles between educator and administrator, and the application always keeps at least one active administrator.

The tests include one in a real browser. It uses an installed Google Chrome, or Microsoft Edge if Chrome is missing, and downloads nothing.

Start the application with:

```sh
npm start
```

The server listens on `127.0.0.1:3000` by default. Behind a reverse proxy, set `TRUST_PROXY` to the number of proxies in front of the app (usually `1`), so that login limits count the visitor's real address. Leave it `false` without a proxy. Configuration defaults to `http://localhost:3000` for `PUBLIC_ORIGIN` outside production.

- [docs/requirements.md](docs/requirements.md): what it must do, in which stages, and what is still open
- [CLAUDE.md](CLAUDE.md): the rules for every agent

AI agents plan, build and review the work with the workflows from [ai-testing](https://github.com/LukaRelic/ai-testing). The owner approves every plan. Results merge by themselves once the tests pass and the other agent has approved them.

**This repository is public.** Never put real names, real data or secrets in code, issues, chats or pull requests.
