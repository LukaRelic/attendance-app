# Tasks

Each group is one issue and one pull request. Read `proposal.md`, `design.md` and `specs/` first; section numbers below refer to `design.md`. No group adds a dependency. Use invented names only.

## 1. Database, shared modules, clock and test data

Agent: copilot
Depends on: none

- [ ] 1.1 Add `migrations/0003_rooms_residents_check.sql` exactly as in design section 4, including the trigger that requires a resident account and the wider audit action list; verify by database tests that a duplicate room name or position, position 0 or 10000, a 61-character name, a mark with state `unchecked` and version 0 are rejected, that linking a resident record to an educator's account fails, that one account can't have two resident records, and that `migrate` applies the file once
- [ ] 1.2 Add the four new actions to `AuditAction` in `src/audit/audit.ts` (section 5); verify by a database test that `recordAudit` stores each of them and still rejects an unknown action
- [ ] 1.3 Add `src/check/check-day.ts` (section 3); verify by unit tests every reference instant in the section 3 table (normal night, both daylight saving nights, midnight), that `openCheckDate` at 05:59 and 06:00 Vienna time returns the previous and the same date, that `addDays` crosses month and year ends, that `formatTime` returns Vienna time, and that `Intl` resolves `Europe/Vienna`
- [ ] 1.4 Add `src/residents/names.ts` and the room name and position helpers (section 5); verify by unit tests that `Zoë-Marie`, `O'Beispiel` and `Anna Lena` are valid, that names are NFC-normalized and trimmed, that empty, 61 characters, `<script>`, `-Lina` and a name with a control character are invalid, and that `parsePosition` accepts `1` and `9999` and refuses `0`, `10000`, `12a` and `zwölf`
- [ ] 1.5 Add `src/rooms/repository.ts` and `src/residents/repository.ts` with the signatures in section 5, and move `UUID_PATTERN` to `src/http/ids.ts`; verify by database tests that `createRoom` throws `RoomNameTakenError` and `RoomPositionTakenError`, that `listRooms` orders by position, that `createResident` creates a resident account with a temporary password and the record in one transaction and leaves nothing behind when the username is taken or the room is unknown, that the account row holds no names, and that `moveResident` returns `'unchanged'` for the same room and the room IDs otherwise
- [ ] 1.6 Add the empty `registerRoomRoutes` and `registerCheckRoutes` and register them in `buildApp`, and add `now?: () => Date` to `AppOptions` and `buildTestApp` (sections 2 and 5); verify `npm run check` passes and an existing HTTP test still builds the app
- [ ] 1.7 Add `test/helpers/facility.ts` with `createTestRoom`, `createTestResident` and `seedFacility` (section 11), using invented names and one precomputed hash for seeded residents; verify by a database test that `seedFacility()` creates 100 rooms, 200 residents with unique usernames and 30 educators who can log in, in under 30 seconds

## 2. Rooms and residents set-up for administrators

Agent: copilot
Depends on: 1

- [ ] 2.1 Add `GET /rooms` and `POST /rooms` in `src/rooms/routes.ts` with `src/views/rooms.eta` and `src/i18n/de/rooms.json` (design section 6); verify by HTTP tests that an administrator creates a room and sees rooms ordered by position with their residents, that invalid and taken names and positions get 400 with a German message and create nothing, that `room.created` is recorded with the room ID only, and that a room name `<b>x</b>` is shown escaped
- [ ] 2.2 Add `GET /residents/new` and `POST /residents` with `src/views/resident-new.eta` and `src/i18n/de/residents.json` (section 6); verify by HTTP tests that an administrator creates a resident and sees the temporary password once with `Cache-Control: no-store`, that the new account must change its password at first login, that `account.created` and `resident.created` are written in the same transaction, and that invalid names, a taken username, a malformed or unknown room ID create neither an account nor a record
- [ ] 2.3 Add `POST /residents/:id/room` and the move form on the room list (section 6); verify by HTTP tests that a move changes the room and records `resident.moved` with the resident ID and both room IDs, that moving to the same room writes nothing, that an unknown resident gets 404 and an unknown room 400, and that an existing mark for tonight stays with the resident
- [ ] 2.4 Add the start-page link "Zimmer und Bewohner" for administrators only; verify by HTTP tests that administrators see it and educators and residents don't
- [ ] 2.5 Verify by HTTP tests that an educator and a resident each get 403 for every route of this group, that nothing changes and that `access.denied` is recorded
- [ ] 2.6 Document in the README how an administrator sets up rooms and residents, and that accounts for residents should be created with the resident form so they appear in the check; verify the documented paths exist

## 3. Marking residents room by room

Agent: claude
Depends on: 1

- [ ] 3.1 Add `GET /check` and `GET /check/:date/rooms/:roomId` with `src/views/check-room.eta` and `src/i18n/de/check.json` (design sections 6 and 7); verify by HTTP tests that `/check` redirects to the open date, that a room page lists its residents by family name with Present and Absent forms carrying `version=0`, that it shows previous and next room links by position, that an empty room says so, that the last closed check shows marks without any form, that an older date or an unknown room gets 404, and that the page contains no `<script>`
- [ ] 3.2 Add `applyMark` in `src/check/repository.ts` and `POST /check/:date/residents/:residentId/mark` (section 9); verify by HTTP tests that a first tap saves the mark with the educator and the clock's time and redirects to the room at `#resident-<id>`, that the page then shows the state, username and `HH:MM`, that a repeated tap changes nothing, that an unknown state including `unchecked` gets 400, that an unknown resident gets 404, and that forged `roomId`, `markedBy` and `markedAt` fields are ignored
- [ ] 3.3 Add corrections (sections 7 and 9); verify by HTTP tests that a correction with each reason code saves the new state with a higher version and writes one `attendance.corrected` entry with the details from section 9, that a missing or unknown reason gets 400 and changes nothing, that an extra text field is stored nowhere, and that the room page offers the change form with the three German reasons
- [ ] 3.4 Add conflict handling; verify by a test that sends twenty mark posts with `version=0` for one resident from different educators at the same moment and finds one row with version 1 and every other response 409 or a redirect for the same state, and by HTTP tests that a stale correction gets 409 showing the saved state, its educator and time
- [ ] 3.5 Add the closing rule with the injected clock (section 3); verify by HTTP tests that a correction sent at 06:00 from a page loaded at 05:58 gets 409 with the closed notice and no change or audit entry, that marks at 23:50 and 00:10 belong to the same check, and that on both 2027 daylight saving nights a mark at the last accepted instant is saved and one at the first refused instant gets 409
- [ ] 3.6 Add the next-room redirect (spec "Moving on when a room is complete", design sections 7 and 9); verify by HTTP tests that marking the last unchecked resident of a room redirects to the next room by position with unchecked residents, skipping complete and empty rooms, that the page shows the "vollständig" notice with a link back, that the last resident of the whole check redirects to `/check/<date>?done=<roomId>` (group 4 asserts the notice on the overview), that a correction, a repeated tap and a tap with other residents still unchecked stay on the same room, and that a malformed or unknown `done` value is ignored
- [ ] 3.7 Add the room page styles to `src/public/app.css` (section 7); verify by a test that the stylesheet sets a minimum height and width of at least 44px for the mark buttons
- [ ] 3.8 Verify by HTTP tests that a resident and an administrator each get 403 for every route of this group, that no mark is saved and that `access.denied` is recorded

## 4. Overview and educators' start page

Agent: copilot
Depends on: 2, 3

- [ ] 4.1 Add `GET /check/:date` with `src/views/check-overview.eta` and its keys in `src/i18n/de/check.json` (design section 8); verify by HTTP tests that it lists rooms by position with "vollständig", "offen (n)" or "keine Bewohner", lists unchecked and absent residents with their room, shows correct counts, counts a moved resident in the new room, links to each room page, and shows the "vollständig" notice for a valid `done` room ID
- [ ] 4.2 Verify by an HTTP test that the last closed check's overview is shown read-only after 06:00 and an older date gets 404
- [ ] 4.3 Add the start-page link "Anwesenheitskontrolle" for educators only and a link to the overview on each room page; verify by HTTP tests that educators see it and administrators and residents don't
- [ ] 4.4 Verify by HTTP tests that a resident and an administrator get 403 for the overview

## 5. Access, privacy, scale and browser checks across stage 2

Agent: claude
Depends on: 2, 3, 4

- [ ] 5.1 Add `test/http/stage2-access.test.ts` (design section 12); verify it asserts 403, unchanged rows and `access.denied` for every stage 2 route and wrong role, 303 or 401 without a session, and fails when a route under `/rooms`, `/residents` or `/check` is missing from its table
- [ ] 5.2 Add `test/http/stage2-privacy.test.ts`; verify that after room and resident set-up, marks, a conflict, a correction and a forced server error, no captured log line, error page or audit entry contains a seeded first name, family name or room name, and that a resident's 403 pages contain no seeded name
- [ ] 5.3 Add `test/http/check-scale.test.ts` with `seedFacility()`; verify that 30 educators marking all 200 residents across 100 rooms lead to an overview with every room complete and the right counts, and that marking half first shows the other half as not yet checked
- [ ] 5.4 Move `launchBrowser` and `freePort` to `test/helpers/browser.ts` and add `test/e2e/check.test.ts` (section 13); verify it passes at 390 × 844 and 820 × 1180, with marks, a correction, the jump to the next room after each completed room and the overview shown as the server saved them, no horizontal scrolling and buttons of at least 44 × 44 CSS pixels, and that `test/e2e/login.test.ts` still passes
- [ ] 5.5 Run `npm run check` and fix anything stage 2 broke; verify it passes and record in the handoff note which of the proposal's "Needed from the owner" items are still open

## Workflow follow-up

- The owner confirmed the three choices in the proposal's "Needed from the owner" (1–3) and added the jump to the next room.
- Management or the data protection officer decide items 4–9 before any real data is used.
- Archive the change after all groups are merged and the owner has tried the result.
