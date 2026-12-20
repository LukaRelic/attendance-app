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
  -p 5432:5432 \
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

If the first administrator's temporary password expires before it is used, an operator with database access can remove that unused account and run the command again:

```sql
DELETE FROM users
WHERE role = 'administrator'
  AND must_change_password
  AND temp_password_used_at IS NULL;
```

The existing audit entries remain.

Start the application with:

```sh
npm start
```

The server listens on `127.0.0.1:3000` by default. Configuration defaults to `http://localhost:3000` for `PUBLIC_ORIGIN` outside production.

- [docs/requirements.md](docs/requirements.md): what it must do, in which stages, and what is still open
- [CLAUDE.md](CLAUDE.md): the rules for every agent

AI agents plan, build and review the work with the workflows from [ai-testing](https://github.com/LukaRelic/ai-testing). The owner approves every plan. Results merge by themselves once the tests pass and the other agent has approved them.

**This repository is public.** Never put real names, real data or secrets in code, issues, chats or pull requests.
