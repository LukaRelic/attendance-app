# Proposal

## Why

Stage 1 built accounts, login, roles and the audit log, but educators still do the 8 p.m. check on paper. This is stage 2 of `docs/requirements.md` ("Rooms, residents and the 8 p.m. check for educators"), with the open questions for this stage settled in issue #1 and issue #22.

## What Changes

- **Rooms.** Administrators create a room with a name and a position number. The position number sets the order of the check.
- **Residents.** Administrators create a resident with a username, a first name, a family name and a room. This creates the resident's account in the same step and shows its temporary password once. The resident record holds the names and is linked one-to-one to the account. Accounts still store no names.
- **Room moves.** Administrators move a resident to another room. Moves go into the audit log.
- **The 8 p.m. check.** Educators go through the rooms in order of position number. Each resident gets one tap, Present or Absent. There is no whole-room button. Each tap is a plain HTML form post with no JavaScript, and the page reloads at the same room showing what the server saved. It works on a phone and a tablet.
- **Three states:** present, absent and not yet checked. Every mark shows the educator's username and the time. A mark can't go back to "not yet checked".
- **Simultaneous taps.** Each tap carries the version the educator saw. If another educator changed the mark in the meantime, the server refuses the tap and shows the current state, who set it and when. Tapping the state that is already saved changes nothing.
- **Closing time.** The check for a date stays open until 06:00 the next morning, `Europe/Vienna`, enforced on the server. After that, educators can only read it.
- **Corrections.** Any educator may change a mark while the check is open. A correction needs a reason from a fixed list ("falsch angetippt", "später zurückgekommen", "sonstiges") with no free text, and goes into the audit log with the old state, the new state, the educator and the time.
- **Next room.** When a tap marks the last unchecked resident in a room, the page moves on to the next room that still has unchecked residents, with a notice that the room is complete and a link back to it. When every room is complete, it opens the overview.
- **Overview.** Shows which rooms are fully checked and which residents are not yet checked or absent.
- **Audit log.** New entries for room creation, resident creation, room moves and corrections. They refer to residents and rooms by internal ID, never by name.
- All new text is German and lives in the translation files.
- Tests with invented data sized for 200 residents, 100 rooms and 30 educators, including two educators marking the same resident at once, a check crossing midnight, a correction refused after 06:00, the daylight saving time changeovers, 403 for every stage 2 route taken by the wrong role, and a Playwright browser test of the check at phone and tablet sizes.

### Covered requirements

From `docs/requirements.md`: Educators ("see all residents, their rooms, and who belongs to each room", "go through the rooms in order and mark each resident present or absent", "see which rooms are checked and which residents are not", "correct entries when necessary"); Administrators (manage residents, rooms and room assignments, the create and move part only); Attendance states (present, absent and not yet checked, each mark verified by an educator); Use (few taps, phone and tablet); Tests ("two people recording attendance at the same time, and checks that are incomplete or wrong", "educators can't do administrators' work", end-to-end test of the educators' main task). Open questions settled for this stage: how many residents, rooms and educators (up to 200, 100 and 30), how corrections are recorded and until when (reason from a fixed list, until 06:00), whether anyone is notified when a resident is missing (no, the app only shows who is absent), offline use (none, as in stage 1).

### Left out (smallest version)

- Renaming or deleting rooms and residents, changing names, deactivating accounts, and moving several residents at once: stage 4 (administration).
- Attendance history beyond the check that closed most recently, retention, export and deletion: stage 4.
- The "outside" state, residents' own reports, and the residents' area: stage 3. Until then no status is ever reported by a resident, so every mark shown is an educator's.
- Excused absences, such as weekends at home: stage 3 or 4, decided by management (see below). Until then every resident who is away shows as absent.
- Notifications of any kind, and any workflow for a missing resident.
- A whole-room button, client-side JavaScript, offline use, and a JSON API.
- A separate "check started" or "check finished" action. A check exists for every date; it is complete when every resident has a mark.
- Showing who opened which list (read access logging), until management decides it is needed (see below).

## Capabilities

### New Capabilities

- `rooms-and-residents`: rooms with a name and position number, resident records with names linked one-to-one to resident accounts, and the administrator forms to create rooms and residents and to move a resident to another room.
- `attendance-check`: the daily check: which check is open, the three states, marking residents room by room, simultaneous taps, corrections with a reason, the closing time at 06:00 Vienna time, and the overview.

### Modified Capabilities

- `audit-log`: more actions are recorded (room created, resident created, resident moved, attendance corrected), and entries may refer to residents and rooms by internal ID, never by name.

## Impact

- New code under `src/rooms/`, `src/residents/`, `src/check/`, new views and the translation files `src/i18n/de/rooms.json`, `residents.json` and `check.json`; changes to `src/http/app.ts` (route registration and an injectable clock), `src/audit/audit.ts` (new actions) and the start page.
- A new migration, `migrations/0003_rooms_residents_check.sql`, with three tables and a wider list of audit actions.
- New tests under `test/`, including `test/e2e/check.test.ts` with the existing `playwright-core`.
- **No new dependency.** Time zone handling uses `Intl.DateTimeFormat`, which Node 24 ships with full time zone data.

## Needed from the owner

Nothing for CI or secrets: the PostgreSQL service and the installed browser that stage 1 uses are enough.

Confirmed by the owner in pull request 23 (answers 1a, 2a, 3a, 4a):

1. **Reading the closed check.** Educators read the check that closed most recently, without forms, until the next one closes, and nothing older. Older checks wait for history in stage 4.
2. **Administrators and the check.** Only educators open and mark the check, and only administrators set up rooms and residents. A person who does both uses two accounts.
3. **When a check opens.** The check for a date is open from 06:00 that day until 06:00 the next day. Educators can mark residents before 8 p.m. if they want to.

Added by the owner:

- **Jump to the next room.** After the last unchecked resident of a room is marked, the app opens the next room that still needs checking (see the attendance-check spec). This saves one tap per room, about 100 taps an evening at full size.

To be decided by management or the data protection officer. The plan lists these as open and settles none of them:

4. **Names of residents.** Whether first and family names may be stored for this purpose, and on what legal basis for minors.
5. **Retention.** How long attendance marks, corrections and resident records are kept. Until this is decided, staging holds invented data only, and nothing is deleted automatically.
6. **Read access in the audit log.** Whether opening the check list or the overview counts as "access to sensitive information" that must be recorded. The plan does not record it.
7. **Educators' own phones.** Whether educators may use their own phones for the check, and under which rules. The app sends `Cache-Control: no-store` and keeps sessions short (stage 1), but it can't control the device.
8. **A missing resident at 8 p.m.** What staff do then. The app only shows who is absent.
9. **Excused absences.** Whether they come in stage 3 or 4. Until then, every resident away for the weekend shows up as absent on the overview.
