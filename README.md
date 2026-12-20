# Attendance app

A web application that replaces paper attendance lists in a residential facility for students. The current version provides a project foundation and placeholder page.

## Setup

Use Node.js 24 or later. Install the locked dependencies and run the checks:

```sh
npm ci
npm run check
```

Set the required environment variables before starting the placeholder server. For local development, set `DATABASE_URL` and use `NODE_ENV=development`; configuration defaults to `http://localhost:3000` for `PUBLIC_ORIGIN` outside production.

```sh
export DATABASE_URL='postgres://localhost/attendance'
export NODE_ENV=development
npm start
```

The server listens on `127.0.0.1:3000` by default.

- [docs/requirements.md](docs/requirements.md): what it must do, in which stages, and what is still open
- [CLAUDE.md](CLAUDE.md): the rules for every agent

AI agents plan, build and review the work with the workflows from [ai-testing](https://github.com/LukaRelic/ai-testing). The owner approves every plan. Results merge by themselves once the tests pass and the other agent has approved them.

**This repository is public.** Never put real names, real data or secrets in code, issues, chats or pull requests.
