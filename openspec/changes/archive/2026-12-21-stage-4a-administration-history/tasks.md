# Tasks

Each group is one issue and one pull request. Read `proposal.md`, `design.md` and `specs/` first. Section numbers below refer to `design.md`. No group adds a dependency, and there is no project setup. Use invented names only.

## 1. Database migration and shared helpers

Agent: copilot
Depends on: none

- [x] 1.1 Add `migrations/0005_administration_history.sql` exactly as in design section 2; verify by database tests that `migrate` applies it once, that all existing accounts have `deactivated_at` NULL, and that `recordAudit` stores each of the eight new actions and still rejects an unknown one
- [x] 1.2 Verify the role trigger by database tests: changing the role of an account linked to a resident record to `educator` fails and leaves the role unchanged, and changing an educator without a resident record to `administrator` and back succeeds
- [x] 1.3 Verify the `attendance_corrections` table by database tests: a row with equal old and new state, an unknown state or an unknown reason is rejected, and UPDATE, DELETE and TRUNCATE raise an error and leave the rows unchanged
- [x] 1.4 Verify the `excused_absences` table by database tests: a range with the last date before the first, or covering 32 dates, is rejected; setting `cancelled_by` and `cancelled_at` once succeeds; a second cancellation, changing a date, setting only one of the two cancellation columns, DELETE and TRUNCATE all raise an error and leave the row unchanged
- [x] 1.5 Add the eight new actions to `AuditAction` in `src/audit/audit.ts` and `findActiveResidentById` to `src/residents/repository.ts` (section 3); verify by a database test that it returns an active resident and null for a deactivated or unknown one, and that `npm run check` passes

## 2. Deactivation, reactivation and role changes

Agent: claude
Depends on: 1

- [x] 2.1 Add `deactivatedAt` to `Account` and `listAccounts`, and add `src/accounts/administration.ts` with the three functions and the steps in design section 4; verify by database tests with a fixed clock every result kind of each function, that deactivation and role changes delete the target's sessions and write their audit entry with only the role or the two roles in the details, and that `unchanged` and refused results write no entry and keep the sessions
- [x] 2.2 Verify the concurrency rules by database tests: the only two active administrators deactivating each other at the same moment leave exactly one active administrator, the same holds for demoting each other, and an actor deactivated by another transaction gets `actor_inactive`
- [x] 2.3 Add the three account routes and the 409 for resetting a deactivated account (section 5), and pass `now` to `registerAccountRoutes` in `buildApp`; verify by HTTP tests that an administrator deactivates an educator logged in on two devices and both sessions are sent to the login page, reactivates them and they log in with the old password, changes an educator to administrator and back, gets 403 on their own account with `access.denied` recorded, gets 400 for a resident account, for the role `resident` and with a forged `targetRole` field, gets 409 for a deactivated account's role and password reset, and gets 404 for an unknown or malformed ID
- [x] 2.4 Update `src/views/accounts.eta` and `accounts.json` (section 5); verify by HTTP tests that the list shows "aktiv" and "deaktiviert", that an active educator has reset, deactivate and role buttons, that a deactivated account has only "Reaktivieren", that a resident has no role form, and that the own account has no buttons
- [x] 2.5 Refuse deactivated accounts in `loadSession` and `POST /login` (section 6); verify by HTTP tests that a deactivated account's correct password gets the same status and message as a wrong one, starts no session and writes `login.failed` with reason `deactivated`, that the attempt counts towards the username limit, and that a session row left for a deactivated account redirects page requests to `/login` and gets 401 for POST
- [x] 2.6 Add one sentence to `README.md` that administrators deactivate accounts and change roles between educator and administrator, and that at least one active administrator always remains; run `npm run check` and verify it passes

## 3. Room and resident forms

Agent: copilot
Depends on: 1

- [x] 3.1 Add `updateRoom`, `POST /rooms/:id` and the room form on `/rooms` (design section 7); verify by HTTP tests that a room is renamed and moved to a new position and appears in the new order in the room list and the check, that a taken name or position, an empty or 41-character name and the positions 0 and `zwölf` get 400 with a German message and leave the room unchanged, that the current values change nothing and write no entry, that an unknown room gets 404, and that `room.updated` holds only the room ID
- [x] 3.2 Add `renameResident`, `POST /residents/:id/name` and the name form on `/rooms` (section 7); verify by HTTP tests that a family name is corrected and shown in the room list and the check with the username and room unchanged, that an empty name and `<script>` get 400 with nothing changed, that unchanged names write no entry, that an unknown or deactivated resident gets 404, and that `resident.renamed` holds only the resident ID and the account as target
- [x] 3.3 Show only active residents in the room list and refuse moving a deactivated resident (section 7); verify by HTTP tests, setting `deactivated_at` with SQL, that a deactivated resident isn't listed and their record still exists, and that the move form for them gets 404 with the room unchanged
- [x] 3.4 Add both new routes to the `ROUTES` table of `test/http/stage2-access.test.ts` with `allowed: 'administrator'`; verify that the test passes and refuses educators and residents on both routes with nothing changed
- [x] 3.5 Extend the privacy test pattern of `test/http/stage2-privacy.test.ts`; verify that after renaming a room and a resident no captured log line, error page or audit entry contains the old or new names, and run `npm run check`

## 4. Check with active residents and stored corrections

Agent: copilot
Depends on: 1

- [x] 4.1 Limit the check queries and `applyMark` to active residents, and use `findActiveResidentById` in the closed-check branch (design section 10); verify by HTTP tests, setting `deactivated_at` with SQL, that a deactivated resident with a mark tonight is neither listed nor counted on the overview and room page while the mark still exists, that a room whose only unchecked resident is deactivated counts as fully checked, that a room whose residents are all deactivated is still listed, and that a mark for a deactivated resident gets 404 and saves nothing
- [x] 4.2 Verify by HTTP tests that marking the last unchecked active resident of a room moves on to the next room with an unchecked active resident, skipping rooms whose unchecked residents are all deactivated
- [x] 4.3 Insert each correction into `attendance_corrections` inside `applyMark` (section 10); verify by database and HTTP tests that a correction stores one row with the date, resident, old and new state, reason, previous educator, correcting educator and the clock's time, that the `attendance.corrected` entry is unchanged, and that first marks, repeated taps, 409 conflicts, closed-check refusals and corrections without a reason store no row
- [x] 4.4 Verify that `test/http/check-scale.test.ts` still passes with 10 of the 200 residents deactivated and the counts adjusted, and run `npm run check`

## 5. Excused absences

Agent: claude
Depends on: 2, 3, 4

- [x] 5.1 Add `parseCheckDate` to `src/check/check-day.ts` and `validateRange` to `src/absences/repository.ts` (design section 8); verify by unit tests that `2027-02-29` and `2027-02-30` are rejected and `2028-02-29` accepted, and that `validateRange` reports `in_past`, `reversed` and `too_long` at the exact limits (31 dates accepted, 32 refused)
- [x] 5.2 Add `recordAbsence`, `cancelAbsence` and `listCurrentAndUpcoming` (section 8); verify by database tests with a fixed clock that a range is stored with the actor and time and writes `absence.excused` with only IDs and dates, that an overlapping range returns `overlap`, that two overlapping records for one resident at the same moment store exactly one, that a deactivated resident gets `resident_not_found`, and that cancelling before the start sets the cancellation and writes `absence.cancelled`, cancelling twice changes nothing and writes nothing, and cancelling a started range returns `started`
- [x] 5.3 Add `src/absences/routes.ts`, `absences.eta` and `absences.json`, and register the routes in `buildApp` (section 8); verify by HTTP tests that an educator and an administrator each record a range and see it listed, that only upcoming ranges have a cancel button, that past, reversed, too long, non-existent and overlapping dates get 400 with a German message and save nothing, that an extra reason field is stored nowhere, that cancelling a started range gets 409, that unknown, malformed and deactivated IDs get 404, that the page has no script, and that the back link depends on the role
- [x] 5.4 Show excused ranges in the check and link to the absences page (section 9); verify by HTTP tests that a resident with a range covering the displayed check shows "entschuldigt bis" with the last date on the room page whatever their state, still with both buttons when unmarked, that a range not covering the date or cancelled shows nothing, that the open check links each row to the absences page and the last closed check doesn't, and that the room list links each resident to their absences page
- [x] 5.5 Add the third absent group on the overview (section 9); verify by HTTP tests that an absent resident with a covering range who last reported "Ich gehe" is listed only under "abwesend, entschuldigt", after the other two groups, that the absent count includes all three groups, that an unchecked excused resident shows the line and counts as not yet checked, and that a room where every resident is excused but unmarked isn't fully checked; run `npm run check`

## 6. History

Agent: claude
Depends on: 2, 5

- [x] 6.1 Add `src/history/repository.ts` with `listHistory` and `listCorrections` (design section 11); verify by database tests that a resident with a mark is listed with state, educator and time, that a resident created after the date's check closed is not listed, that one deactivated after the date with a mark is listed and flagged, that one deactivated before the date without a mark is not listed, that `excusedUntil` ignores cancelled ranges, and that corrections come in the order they were made with both educators' usernames
- [x] 6.2 Add `src/history/routes.ts` and `history.eta`, and register them in `buildApp` (section 11); verify by HTTP tests that the history for a past date shows marks, "nicht kontrolliert", "deaktiviert", "entschuldigt bis …", the corrections and the counts, with no form except the date form and no script, that `GET /history` redirects to the last closed check and with `?date=` to that date, and that the open check's date, a future date, `2027-02-30` and `abc` get 404
- [x] 6.3 Write `history.viewed` for every view (section 11); verify by HTTP tests that two views write two entries with the educator and `checkDate` and no names, and that 404 responses and refused requests write none
- [x] 6.4 Add the "Verlauf" links on the start page for educators and on the check overview; verify by HTTP tests that educators see both and administrators and residents see no history link, and run `npm run check`

## 7. Access, privacy and browser checks across stage 4a

Agent: claude
Depends on: 6

- [x] 7.1 Add `test/http/stage4a-access.test.ts` (design section 12); verify it asserts for every new route that each role not allowed gets 403 with nothing changed and `access.denied` recorded, that requests without a session get 303 to `/login` or 401, that the allowed roles get through with the same paths and bodies, and that it fails when a route under `/absences` or `/history` is missing from its table
- [x] 7.2 Extend the privacy tests; verify that after deactivation, a role change, recording and cancelling a range, a correction and history views, no captured log line, error page or audit entry contains a seeded name, room name, password or session token, and that the new audit entries hold only IDs, roles, dates and codes
- [x] 7.3 Add `test/e2e/administration.test.ts` with the existing `playwright-core` helpers; verify that an administrator deactivates an educator, whose open browser session is then sent to the login page and whose login fails, and reactivates them; and, at 390 × 844, that an educator records an excused range from a room page, sees "entschuldigt bis" there, and opens the history of a past date, all without horizontal scrolling
- [x] 7.4 Run `npm run check` and fix anything stage 4a broke; verify it passes, and record in the handoff note that the proposal's "Needed from the owner" items 1–6 are still open

## Workflow follow-up

- Management or the data protection officer decide items 1–6 of the proposal's "Needed from the owner" before any real data is used.
- The owner writes the stage 4b task after this plan is merged, as said in #49.
- Archive the change after all groups are merged and the owner has tried the result.
