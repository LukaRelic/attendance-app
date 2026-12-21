# Proposal

## Why

Stage 4 of `docs/requirements.md` covers "Administration, history, retention, export and deletion". Issue #49 splits it in two. This plan is stage 4a: deactivation, the administration forms, role changes, excused absences, the `attendance_corrections` table and history. Stage 4b comes later and covers the database user split, retention, export and erasure. The owner answered the open points in #49 with "1a 2a 3a 4a 5a 6a 7a".

## What Changes

- **Deactivation (1a).** An administrator can deactivate any account except their own, and reactivate it later. A deactivated account can't log in. The login page shows the usual generic failure message. Every session of the account ends at once, and the server ignores a deactivated account's session even if one is left over. A deactivated resident drops out of the check, the overview and the administrators' room list. Their marks, reports, corrections and excused absences stay. Nothing is deleted. New column `users.deactivated_at`.
- **Role changes (2a).** An administrator can switch an account between educator and administrator. Resident accounts never change role, no account becomes a resident, and nobody changes their own role. The last active administrator can't be demoted or deactivated, even by two administrators acting at the same moment. A role change ends the account's sessions.
- **Administration forms (3a).** An administrator can rename a room, change its position number, and correct a resident's first and family name. Moving residents works as before. Nothing is deleted outright, because deletion is erasure and belongs to 4b.
- **Excused absences (4a).** Educators and administrators record a date range (first to last check date) for a resident, with no reason text, and can cancel it before it starts. A new table `excused_absences` holds the ranges. Educators still mark every resident, and the three states stay as they are. On the overview, an absent resident inside a range is listed under "abwesend, entschuldigt". The room page shows "entschuldigt bis …".
- **`attendance_corrections` (5a).** Corrections stay possible only while the check is open, as now. A new append-only table stores every correction in the same transaction as the mark: date, resident, old state, new state, reason code, earlier educator, correcting educator and time. The `attendance.corrected` audit entry stays.
- **History (6a).** Educators can open any past check date read-only, with its marks, corrections and excused absences. There is no time limit yet. Retention in 4b sets one. Residents keep only their own 7-day report list.
- **Auditing history (7a).** Every view of a past check date writes a `history.viewed` entry with the educator and the date viewed, and no names.
- New audit actions: `account.deactivated`, `account.reactivated`, `account.role_changed`, `room.updated`, `resident.renamed`, `absence.excused`, `absence.cancelled` and `history.viewed`.
- All new text goes in the German translation files.

### Covered requirements

- Educators: "Correct entries when necessary" and "See attendance history, as far as their permissions allow".
- Administrators: "Manage residents, educators, accounts, rooms, room assignments, permissions and settings". Permissions here means the educator and administrator roles.
- Open questions: "Are there excused absences, such as weekends at home?", "May every educator see the full history …" (the first half; how long history is kept waits for 4b) and "How are corrections recorded, and until when are they possible?"
- Privacy: "deactivated accounts".
- Security: role-based access checked on the server, and audit logs for sensitive actions, including access to sensitive information (history views).
- Tests: residents can't reach other residents' records, educators can't do administrators' work, and checks that are incomplete or wrong.

### Left out (smallest version)

These are left for stage 4b:
- The database user split, retention periods, deleting data, export of a person's data and erasure.
- A time limit on history. It comes with retention.
- Deleting rooms, residents or accounts. Deletion means erasure.

These are left out altogether:
- Settings pages. The requirements name "settings", but no setting exists yet that an administrator would change.
- Free-text reasons for excused absences, and changing a range after it has been saved. Cancel it and record a new one instead.
- Corrections after a check has closed (5a keeps the deadline at 06:00).
- History for administrators and residents, history of self-reports, and room membership as it was on a past date. History groups residents by their current room.
- Residents seeing their excused absences or their educator marks (6a).
- A history entry for the read-only last closed check under `/check/:date`. It is part of the check, as in stage 2, and isn't audited.
- Swapping two rooms' position numbers in one step. The administrator moves one room to a free number first.
- Notifications of any kind.

## Capabilities

### New Capabilities

- `excused-absences`: recording, cancelling and listing date ranges in which a resident is excused, and who may do it.
- `attendance-history`: read-only views of past check dates for educators, with marks, corrections and excused absences, and the audit entry for each view.

### Modified Capabilities

- `user-accounts`: deactivation and reactivation, role changes between educator and administrator, at least one active administrator, the account list shows status and the new actions, no reset for deactivated accounts, and the account data includes the deactivation time.
- `authentication`: deactivated accounts can't log in and their sessions stop working.
- `rooms-and-residents`: renaming rooms, changing position numbers, correcting resident names, and deactivated residents leaving the room list.
- `attendance-check`: only active residents take part, corrections are also stored in `attendance_corrections`, the overview gets the group "abwesend, entschuldigt", and the room page shows excused ranges.
- `audit-log`: the new actions, including history views.
- `access-control`: residents are also refused on the new `/absences` and `/history` routes.

## Impact

- New migration `migrations/0005_administration_history.sql`.
- New modules `src/absences/` and `src/history/`, new views and the translation files `src/i18n/de/absences.json` and `src/i18n/de/history.json`.
- Changed: `src/accounts/` (repository, routes, account list), `src/auth/sessions.ts` and `src/auth/routes.ts` (deactivated accounts), `src/rooms/` and `src/residents/` (edit forms, only active residents), `src/check/` (only active residents, the corrections table, excused ranges on the pages), `src/audit/audit.ts`, `src/http/app.ts` and the start page.
- Tests: new database, HTTP and Playwright tests. `test/http/stage2-access.test.ts` gets the two new routes under `/rooms` and `/residents` in its table, because that test fails on unlisted routes. This adds checks and removes none.
- No new dependency, no new secret and no CI change.

## Needed from the owner

The plan builds the feature only on staging with invented data. Before real residents use it, management or the data protection officer must decide the following. The plan lists them and doesn't settle them:

1. Whether a parent's phone call is enough for an educator to record an excused absence, and who may approve one. The app stores only the dates and who recorded them, so staff have to follow the rule outside the app.
2. Whether every educator may see the full history of every resident (6a builds this), or only some educators, or only a limited time. The time limit comes with retention in 4b.
3. Whether a `history.viewed` entry per view is enough to monitor access to history, and who reads the audit log.
4. How long deactivated accounts and their data are kept before erasure. Deactivation deletes nothing. Retention in 4b needs this answer.
5. Whether excused absences may be recorded at all, for what stated purpose, and whether the 31-day limit on one range (design sections 2 and 8) fits the facility's rules.
6. The open items from stage 3 ("Needed from the owner" 1–6 there) are still open.

Agents need nothing else: no new secret, no CI change and no new dependency.
