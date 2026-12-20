# Copilot instructions

Follow the project rules in [CLAUDE.md](../CLAUDE.md). They cover the commands, code style and how to work on an issue, and apply to every agent in this repository.

The essentials:

- Run `npm ci`, then `npm run check`. It must pass before you finish.
- Cover every behaviour change with a test, and stay within the issue's acceptance criteria.
- Do not change `.github/`, `.claude/`, `openspec/` or `CLAUDE.md`.

One difference for Copilot: you work in your own pull request, so ignore the rule about a later job opening it. Put the handoff note in its description.
