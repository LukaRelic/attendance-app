# Proposal

## Why

Stage 3 of `docs/requirements.md` gives residents their own area. They record that they have left the building and that they have returned, and they see their own current status and recent history. Educators then see these reports during the 8 p.m. check, but a report is never treated as verified presence. Issue #1 settled the open points, and issue #36 asks for this plan.

## What Changes

- New residents' area with two routes, `GET /me` and `POST /me/report`, for residents only. The resident always comes from the session, and any ID in the request is ignored. The pages use plain form posts and no JavaScript, and they work on a phone. The buttons are "Ich gehe" and "Ich bin zurück".
- New append-only table `presence_reports` (resident, new state, server time). There is no free text and no check date. Reports never write to `attendance_marks`. Repeating the current state changes nothing. At most 30 state changes per resident per hour are allowed.
- The resident's page shows "Noch keine Meldung" until the first report. After that it shows whichever is newer, the latest report or the open check's educator mark, labelled "selbst gemeldet" or "von Erzieher/in bestätigt" with the time and without the educator's name. It also lists the resident's own reports from the last 7 days (Vienna calendar days), newest first.
- In the check, each resident's room-page row shows their latest self-report next to the buttons, however old it is, with weekday and date when it falls outside the displayed check. The overview splits "abwesend" into "abwesend, ohne Meldung" (first) and "abwesend, selbst gemeldet außer Haus". Residents who are not yet checked show their report in their row there too.
- **BREAKING** Only administrators may reset passwords and see the account list. Educators lose both. This reverses the stage 1 decision that educators may reset residents' passwords.
- Audit log: new actions for the first report after a password reset (with the resetting user's ID) and for rate-limited reports. Refused access is already recorded once per 15 minutes. Ordinary reports are not audited.
- All new text goes in the German translation files.

### Covered requirements

- Residents: "Record that they have left the building and that they have returned", "See their own current status, and their own history where appropriate", "Never see or change anything about another resident".
- Attendance states: "always show where a status comes from" and "A resident's own report never counts as verified presence".
- Security: role-based access checked on the server, audit logs for sensitive actions.
- Tests: residents can't reach other residents' records, and educators can't do administrators' work.

### Left out (smallest version)

- Excused absences such as weekends at home wait for stage 4.
- History beyond 7 days, retention, deletion and export wait for stage 4. The 7-day list only limits what is displayed and deletes nothing.
- Educators get no history of self-reports. They see only the latest report per resident.
- No notifications, no free-text notes, no location, no expected return time.
- Residents get no "forgot password" flow. An administrator resets it as before.
- No change to how educators mark: they still tap Present or Absent themselves, and a report never sets or changes a mark.

## Capabilities

### New Capabilities

- `presence-reports`: residents record leaving and returning, see their own current status and their 7-day history, and the rules for storing reports (append-only, idempotent, rate-limited, resident taken from the session).

### Modified Capabilities

- `attendance-check`: the room page and overview show each resident's latest self-report, and the overview splits absent residents by whether they reported leaving.
- `user-accounts`: only administrators reset passwords and see the account list (reverses stage 1).
- `access-control`: routes for residents take the resident from the session, never from the request. The example scenarios no longer use educator resets.
- `audit-log`: records the first report after a password reset and rate-limited reports. The reset example now uses an administrator.

## Impact

- New migration `migrations/0004_presence_reports.sql`, new module `src/presence/`, new views `me.eta` and `src/i18n/de/presence.json`.
- Changed: `src/accounts/routes.ts` (access rules, `canResetPassword`, start page), `src/check/repository.ts`, `src/check/routes.ts`, the check views, `src/audit/audit.ts`, `src/check/check-day.ts` (one new formatter).
- Tests: the existing tests that expect educators to reset passwords or list accounts are rewritten to expect 403. This follows the spec change and does not weaken them. There are new HTTP, database and Playwright tests.
- No new dependency. Playwright uses the existing `playwright-core` and an installed browser.

## Needed from the owner

The plan builds the feature only on staging with invented data. Before real residents use it, management or the data protection officer must decide the following. The plan lists them and doesn't settle them:

1. Whether leaving and returning times may be recorded at all, for what stated purpose, and on what legal basis for minors. Also whether reporting is a house rule or voluntary.
2. How long reports are kept, and whether that differs from attendance marks. The 7-day history is a display limit, not a deletion rule. The `presence_reports` table is append-only, so a retention rule in stage 4 will need a migration that allows deletion.
3. Whether residents may use their own phones, and what they are told about logging out on shared devices.
4. Whether educators may see self-reports that are days old (decision 6a in #1). This plan shows them, with weekday and date.
5. Whether an audit entry for the first report after a reset is enough protection against staff logging in as a resident, or whether a second person or telling the resident is needed.
6. What staff do when a resident reports "außer Haus" and doesn't come back. The app only shows the report.

Agents need nothing else: no new secret, no CI change and no new dependency.
