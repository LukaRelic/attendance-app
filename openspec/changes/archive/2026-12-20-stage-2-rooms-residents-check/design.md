# Design

## Context

Stage 1 is built and its specs are in `openspec/specs/`. What this design builds on:

- Fastify with server-rendered Eta templates, no client JavaScript, a CSP that allows no scripts (`src/http/security.ts`).
- Every route declares `config: { access: 'public' | Role[] }`; a global hook in `src/http/access.ts` loads the session and the role from the database, checks CSRF on every POST, answers 403 for the wrong role and writes one `access.denied` entry per 15 minutes with `recordRefusal`.
- `withTransaction(pool, fn)`, `recordAudit(db, entry)` and `createAccount(db, { username, role })` (which hashes a temporary password and returns it once).
- One translation file per area in `src/i18n/de/`, keys used as single-quoted literals `t('area.key')`; a test fails on missing and unused keys.
- `test/helpers/app.ts` (`buildTestApp`, `createUser`, `login`, `postForm`, `get`, `csrfFromPage`) and `test/e2e/login.test.ts`, which runs `playwright-core` against an installed Chrome or Edge.

See `proposal.md` for why and what, and `specs/` for the behaviour. This file settles what the five task groups share.

## Goals / Non-Goals

**Goals:**

- The check is correct when two educators tap at the same moment, across midnight and across daylight saving changes, with the server as the only judge of time and state.
- Every new route is covered by the existing access hook and by a test that lists every stage 2 route.
- Names exist in one table, are shown only to staff, and never reach logs or the audit log.

**Non-Goals:**

- Performance work beyond one query per page. 200 residents is small.
- History, retention and deletion (stage 4). The tables are designed so that stage 4 can add them, but nothing here deletes data.
- Changing stage 1 behaviour. The account form keeps its resident role; such accounts have no resident record and do not appear in the check (see Risks).

## Decisions

### 1. No new dependency

Time zone arithmetic uses `Intl.DateTimeFormat` with `timeZone: 'Europe/Vienna'`; Node 24's official builds include full ICU time zone data. A test asserts this, so a Node build without it fails loudly. Alternatives: `luxon` or `date-fns-tz` (a new dependency for about 30 lines), or computing in PostgreSQL with `AT TIME ZONE` (harder to test with an injected clock).

### 2. The clock is injected

`AppOptions` in `src/http/app.ts` gains `now?: () => Date` (default `() => new Date()`), passed to the check routes. `buildTestApp` gains the same option. Tests use a mutable clock:

```ts
const clock = { now: new Date('2027-03-27T19:00:00Z') };
const testApp = await buildTestApp({ now: () => clock.now });
```

`attendance_marks.marked_at` is written from this clock, so tests see consistent times. Audit entries keep the database's `now()` for `occurred_at`, as in stage 1; it records when the row was actually written.

### 3. Which check is open: `src/check/check-day.ts`

```ts
export const CHECK_TIME_ZONE = 'Europe/Vienna';
export const CHECK_CLOSES_AT_HOUR = 6;
export type CheckDate = string;                     // 'YYYY-MM-DD'
export const CHECK_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
export function viennaDateTime(instant: Date): { date: CheckDate; hour: number; minute: number };
export function addDays(date: CheckDate, days: number): CheckDate;   // calendar arithmetic in UTC
export function openCheckDate(now: Date): CheckDate;
  // viennaDateTime(now).date if hour >= 6, else addDays(that date, -1)
export function lastClosedCheckDate(now: Date): CheckDate;           // addDays(openCheckDate(now), -1)
export function isCheckOpen(date: CheckDate, now: Date): boolean;    // date === openCheckDate(now)
export function formatTime(instant: Date): string;                   // 'HH:MM', Vienna time, 24 h
export function formatDate(date: CheckDate): string;                 // 'Sa., 27.03.2027', German
```

The rule works on the local wall-clock hour, never on "now minus 6 hours", so it is right on the 23- and 25-hour days. 06:00 never falls in a skipped or repeated hour in Austria (changes happen at 02:00 and 03:00). A check is open from 06:00 on its date: educators can mark before 8 p.m. (proposal, "Needed from the owner" 3).

Reference instants for tests (all exact):

| Case | Last accepted | First refused |
|---|---|---|
| Normal winter night, check 2027-01-14 | `2027-01-15T04:59:59Z` | `2027-01-15T05:00:00Z` |
| Spring change, check 2027-03-27 (clocks 02:00 → 03:00 on 28 March) | `2027-03-28T03:59:59Z` | `2027-03-28T04:00:00Z` |
| Autumn change, check 2027-10-30 (clocks 03:00 → 02:00 on 31 October) | `2027-10-31T04:59:59Z` | `2027-10-31T05:00:00Z` |
| Midnight, check 2027-01-14 | `2027-01-14T22:50:00Z` (23:50) and `2027-01-14T23:10:00Z` (00:10) both belong to 2027-01-14 | — |

### 4. Database: `migrations/0003_rooms_residents_check.sql`

```sql
CREATE TABLE rooms (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL UNIQUE CHECK (char_length(name) BETWEEN 1 AND 40),
  position integer NOT NULL UNIQUE CHECK (position BETWEEN 1 AND 9999),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE residents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL UNIQUE REFERENCES users (id) ON DELETE RESTRICT,
  first_name text NOT NULL CHECK (char_length(first_name) BETWEEN 1 AND 60),
  family_name text NOT NULL CHECK (char_length(family_name) BETWEEN 1 AND 60),
  room_id uuid NOT NULL REFERENCES rooms (id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX residents_room_id_idx ON residents (room_id);
-- Trigger function residents_require_resident_role(), BEFORE INSERT OR UPDATE OF user_id
-- ON residents FOR EACH ROW: raise an exception unless
-- (SELECT role FROM users WHERE id = NEW.user_id) = 'resident'.

CREATE TABLE attendance_marks (
  check_date date NOT NULL,
  resident_id uuid NOT NULL REFERENCES residents (id) ON DELETE RESTRICT,
  state text NOT NULL CHECK (state IN ('present', 'absent')),
  version integer NOT NULL CHECK (version >= 1),
  marked_by uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  marked_at timestamptz NOT NULL,
  PRIMARY KEY (check_date, resident_id)
);

-- audit_log: replace audit_log_action_check with the stage 1 list plus
-- 'room.created', 'resident.created', 'resident.moved', 'attendance.corrected'.
```

- "Not yet checked" is the absence of a row, so it can't be stored and a mark can't go back to it. Its version is 0.
- `ON DELETE RESTRICT` everywhere: nothing in stage 2 deletes rows, and stage 4 decides how deletion works.
- The current mark is the only stored state. The history of a mark is the audit log: each `attendance.corrected` entry holds the old state and the educator who set it.
- Alternative considered: an append-only marks table with the current state as the latest row. It makes "version" and the overview query harder and duplicates what the audit log already holds.

### 5. Shared module interfaces (group 1)

```ts
// src/audit/audit.ts: AuditAction gains
  | 'room.created' | 'resident.created' | 'resident.moved' | 'attendance.corrected'

// src/residents/names.ts
export const NAME_MAX_LENGTH = 60;
export function normalizeName(input: string): string;  // NFC, trim, runs of whitespace → one space
export function isValidName(normalized: string): boolean;
  // 1–60 code points, /^\p{L}[\p{L}\p{M} .'’-]*$/u

// src/rooms/repository.ts
export interface Room { id: string; name: string; position: number }
export class RoomNameTakenError extends Error {}
export class RoomPositionTakenError extends Error {}
export function normalizeRoomName(input: string): string;   // NFC, trim, collapse whitespace
export function isValidRoomName(normalized: string): boolean; // 1–40 code points, no \p{C}
export function parsePosition(input: string): number | null;  // /^\d{1,4}$/ and 1–9999, else null
export function createRoom(db: Queryable, input: { name: string; position: number }): Promise<Room>;
export function findRoomById(db: Queryable, id: string): Promise<Room | null>;
export function listRooms(db: Queryable): Promise<Room[]>;   // ORDER BY position

// src/residents/repository.ts
export interface Resident {
  id: string; userId: string; username: string;
  firstName: string; familyName: string; roomId: string;
}
export function createResident(client: PoolClient, input: {
  username: string; firstName: string; familyName: string; roomId: string;
}): Promise<{ resident: Resident; temporaryPassword: string }>;
  // createAccount(role 'resident') + INSERT residents, in the caller's transaction;
  // throws UsernameTakenError, InvalidUsernameError, RoomNotFoundError
export class RoomNotFoundError extends Error {}
export function findResidentById(db: Queryable, id: string): Promise<Resident | null>;
export function listResidentsByRoom(db: Queryable): Promise<Resident[]>;
  // ORDER BY room position, family_name, first_name, id
export function moveResident(client: PoolClient, residentId: string, roomId: string):
  Promise<{ fromRoomId: string; toRoomId: string } | 'unchanged'>;
  // SELECT ... FOR UPDATE, then UPDATE room_id and updated_at
```

`src/rooms/routes.ts` exports `registerRoomRoutes(app, { pool })` and `src/check/routes.ts` exports `registerCheckRoutes(app, { pool, now })`. Group 1 adds both as empty functions and registers them in `buildApp` next to `registerAccountRoutes`, so groups 2 and 3 never edit `app.ts`.

Repositories take the role-free data only; permission checks stay in the routes and the access hook. All identifiers in URLs and forms are checked against the UUID pattern from `src/accounts/routes.ts` (move it to `src/http/ids.ts` as `UUID_PATTERN` in group 1) and answer 404 (path) or 400 (form field) when malformed.

### 6. Routes

| Method and path | Access | Behaviour |
|---|---|---|
| `GET /rooms` | administrator | Rooms by position, each with its residents (family name, first name, username) and a move form per resident (select of all rooms + button). Form to create a room. Link to `/residents/new`. |
| `POST /rooms` | administrator | Body `name`, `position`, `_csrf`. 400 with the page and a German message for invalid or taken values. One transaction: `createRoom` + `room.created { roomId }`. 303 to `/rooms`. |
| `GET /residents/new` | administrator | Form: username, first name, family name, room (select by position). |
| `POST /residents` | administrator | Body `username`, `firstName`, `familyName`, `roomId`, `_csrf`. 400 with the form for invalid input, taken username or unknown room. One transaction: `createResident`, `account.created { role: 'resident' }` and `resident.created { residentId, roomId }`, both with the account as target. Shows the temporary password once with `Cache-Control: no-store` (reuse `temporary-password.eta`). |
| `POST /residents/:id/room` | administrator | Body `roomId`, `_csrf`. Unknown resident → 404, unknown room → 400. One transaction: `moveResident`; unless `'unchanged'`, `resident.moved { residentId, fromRoomId, toRoomId }` with the account as target. 303 to `/rooms`. |
| `GET /check` | educator | 303 to `/check/<openCheckDate>`. |
| `GET /check/:date` | educator | Overview (section 8). `:date` must be the open or the last closed check, else 404. |
| `GET /check/:date/rooms/:roomId` | educator | Room page (section 7). Same date rule; unknown room → 404. |
| `POST /check/:date/residents/:residentId/mark` | educator | Body `state`, `version`, optional `reason`, `_csrf`; anything else is ignored. Section 9. |

Names on the start page links: administrators get "Zimmer und Bewohner" (`/rooms`), educators get "Anwesenheitskontrolle" (`/check`). Administrators get no link to the check and educators none to `/rooms` (proposal, "Needed from the owner" 2).

Body schemas set `maxLength` on every field (names 200, room name 200, IDs 64, `state` 16, `version` 10, `reason` 32) so oversized input is refused before any work; exact rules are then checked in code, as in stage 1.

### 7. Room page

- Heading: room name, date (`formatDate`), and "offen bis 06:00" or "abgeschlossen".
- Links: previous room and next room by position, with no wrap-around (group 3), and the overview (group 4, once it exists).
- One `<li id="resident-<residentId>">` per resident, ordered by family name, first name: the name, then the state as text ("Anwesend", "Abwesend", "Noch nicht kontrolliert") and, for marks, "<username>, <HH:MM>". State is never shown by colour alone.
- Not yet checked, open check: two forms side by side, each posting `state` (`present` or `absent`) and `version=0`. Buttons "Anwesend" and "Abwesend".
- Marked, open check: one form to change to the other state, with `version=<current>` and a `<select name="reason" required>` whose first option is empty ("Grund wählen") followed by the three reasons. Button "Ändern zu Abwesend" or "Ändern zu Anwesend".
- Closed check: states only, no forms.
- After a successful or unchanged tap: `303 /check/<date>/rooms/<roomId>#resident-<residentId>`, with the resident's *current* room from the database, except when the tap completed the room (below).
- **Next room.** When `applyMark` returns `saved` for a first mark (not a correction) and the resident's room now has no unchecked resident, the route looks up the next room by position after it that has at least one resident without a mark for this date, with no wrap-around. Found: `303 /check/<date>/rooms/<nextRoomId>?done=<roomId>`; none: `303 /check/<date>?done=<roomId>`. The target page loads the room named by `done` from the database (malformed or unknown → ignored) and shows "Zimmer {name} ist vollständig." with a link back to it. The parameter carries only a room ID, so it can't inject text. The lookup runs after the transaction commits; a tap by another educator in between can at worst send the educator one room early or late, which changes only the redirect.
- 409 responses render this page for the resident's current room, with a notice at the top and in the resident's row (section 9).

Reason codes and German labels, the only allowed values:

| Code | Label (`check.json`) |
|---|---|
| `mistap` | falsch angetippt |
| `returned_later` | später zurückgekommen |
| `other` | sonstiges |

CSS (only group 3 edits `src/public/app.css` in parallel with others): buttons at least 44 × 44 CSS px with at least 8 px between them, the row wraps on narrow screens, no fixed widths over 360 px, `font-size` at least 16 px on inputs and selects so phones don't zoom.

### 8. Overview

One query for the date: rooms `LEFT JOIN residents LEFT JOIN attendance_marks ON (check_date, resident_id)`, ordered by position, family name, first name. Shows:

- Counts: present, absent, not yet checked, total.
- Rooms by position, each linking to its room page, with "vollständig" when every current resident has a mark, "offen (n)" otherwise, and "keine Bewohner" for empty rooms (not counted as open).
- A list "Noch nicht kontrolliert" and a list "Abwesend", each with name and room.

Completion is computed from the current room membership, so a move during the check counts the resident in the new room.

### 9. Saving a tap

`applyMark(pool, input)` in `src/check/repository.ts`:

```ts
export type MarkState = 'present' | 'absent';
export type ReasonCode = 'mistap' | 'returned_later' | 'other';
export interface SavedMark { state: MarkState; version: number; markedBy: string; markedByUsername: string; markedAt: Date }
export type MarkResult =
  | { kind: 'saved'; roomId: string; firstMark: boolean }
  | { kind: 'unchanged'; roomId: string }
  | { kind: 'conflict'; roomId: string; current: SavedMark | null }
  | { kind: 'reason_required' }
  | { kind: 'resident_not_found' };
export function applyMark(pool: Pool, input: {
  checkDate: CheckDate; residentId: string; state: MarkState; seenVersion: number;
  reason: ReasonCode | null; educatorId: string; now: Date;
}): Promise<MarkResult>;
```

The route does, in order:

1. Validate the body: `state` ∈ {present, absent}, `version` matches `/^\d{1,9}$/`, `reason` empty or a known code. Otherwise 400 (German error page). "Not yet checked" is not a valid state.
2. Date: not the open or last closed check → 404. The last closed check → 409, "Diese Kontrolle ist abgeschlossen", with the read-only room page. The check is decided with `now()` from the injected clock at this moment; nothing from the request.
3. `applyMark` in one transaction:
   - Load the resident (404 if missing).
   - `SELECT ... FROM attendance_marks WHERE check_date = $1 AND resident_id = $2 FOR UPDATE`.
   - No row and `seenVersion = 0`: `INSERT ... (version 1) ON CONFLICT DO NOTHING RETURNING`. If the insert returned nothing, another educator won the race: re-read the row and continue below as if it had existed.
   - Row exists and `row.state = state`: `unchanged`, whatever the version.
   - `row.version ≠ seenVersion` (or no row but `seenVersion > 0`): `conflict` with the current mark.
   - Otherwise this is a correction: no reason → `reason_required` (400). Else `UPDATE ... SET state, version = version + 1, marked_by, marked_at WHERE version = seenVersion` and `recordAudit` `attendance.corrected` with actor = educator, target = the resident's account, details `{ residentId, checkDate, from, to, reason, previousMarkedBy }`.
4. `saved` with `firstMark` → next-room rule (section 7); other `saved` and `unchanged` → 303 to the room (section 7). `conflict` → 409 with "Bereits von {username} um {time} als {state} erfasst. Bitte prüfen Sie den aktuellen Stand."

The row lock plus `ON CONFLICT DO NOTHING` means two transactions can't both save: the second either sees the first's row (conflict or unchanged) or loses the insert. A first mark is not audited (spec); the row holds who and when.

### 10. Translations and views

| File | Group | Content |
|---|---|---|
| `src/i18n/de/rooms.json` | 2 | room list, room form, move form, errors |
| `src/i18n/de/residents.json` | 2 | resident form, created page, errors |
| `src/i18n/de/check.json` | 3, extended by 4 | room page, states, reasons, conflict and closed notices (3); overview (4) |
| `src/i18n/de/common.json` / `accounts.json` | 2, 4 | start-page links |

Views: `rooms.eta`, `resident-new.eta` (group 2), `check-room.eta` (group 3), `check-overview.eta` (group 4).

### 11. Test data and helpers

`test/helpers/facility.ts` (group 1):

```ts
export function createTestRoom(pool: Pool, position: number, name?: string): Promise<Room>;
export function createTestResident(pool: Pool, input: { roomId: string; username?: string;
  firstName?: string; familyName?: string }): Promise<Resident>;
export function seedFacility(pool: Pool, sizes?: { rooms?: number; residents?: number; educators?: number }):
  Promise<{ rooms: Room[]; residents: Resident[]; educators: TestUser[] }>;
  // defaults 100 rooms (positions 1–100, "Zimmer 1"…), 200 residents (two per room), 30 educators
```

- Names are invented: first names combined from a fixed list (for example `Lina`, `Timo`, `Zoë`, `Aris`) and family names that are obviously made up (`Beispiel`, `Muster`, `Probestein`, `Erfundner`), with a number suffix in usernames (`bewohner.001`). No real people.
- Resident accounts in the seed get one precomputed Argon2id hash, inserted directly, so seeding 200 residents doesn't run 200 hashes. Educators use `createUser` so tests can log in as them.
- `buildTestApp({ now })` (section 2).
- `test/helpers/browser.ts` (group 5): `launchBrowser()` and `freePort()` moved from `test/e2e/login.test.ts`, which imports them.

Test files: `test/unit/check-day.test.ts`, `test/unit/names.test.ts`, `test/db/rooms-residents.test.ts` (1); `test/http/rooms.test.ts` (2); `test/http/check-marks.test.ts`, `test/db/check-concurrency.test.ts` (3); `test/http/check-overview.test.ts` (4); `test/http/stage2-access.test.ts`, `test/http/stage2-privacy.test.ts`, `test/http/check-scale.test.ts`, `test/e2e/check.test.ts` (5).

### 12. Route access test (group 5)

`test/http/stage2-access.test.ts` holds a table of every stage 2 route with method, a valid path, a valid body and its allowed role. For each route and each role that is not allowed it asserts 403, an unchanged database (row counts of `rooms`, `residents`, `attendance_marks` and the resident's `room_id`), and an `access.denied` entry; without a session it asserts 303 (GET) or 401 (POST). A second test collects every registered route under `/rooms`, `/residents` and `/check` with an `onRoute` hook and fails if one is missing from the table, so a later route can't skip the test.

### 13. Browser test (group 5)

`test/e2e/check.test.ts`, with `playwright-core` and the installed browser as in stage 1. Seed 3 rooms with 2 residents each and one educator. For each viewport, 390 × 844 with `isMobile` and `hasTouch` and 820 × 1180 with `hasTouch`, in a new context:

1. Log in, open the start page, follow "Anwesenheitskontrolle", open the first room.
2. Tap Present for the first resident, Absent for the second; after each reload assert the row text shows the state, the educator's username and a time.
3. Correct the absent resident to present with "später zurückgekommen". The correction stays on the first room.
4. Mark the rest room by room: after the last resident of a room, assert the browser lands on the next room with the "vollständig" notice; after the last room, assert it lands on the overview with all three rooms complete and the counts matching.
5. Assert `document.documentElement.scrollWidth <= window.innerWidth` on the room page and the overview, and that every mark button's bounding box is at least 44 × 44.

The page has no scripts, so the test also proves the check works without JavaScript.

## Risks / Trade-offs

Security and privacy risks, with handling and tests:

| Risk | Handling | Test (group) |
|---|---|---|
| A new route forgets its role. | Every route declares `access`; the app refuses to start otherwise; one hook checks it. | Route table covers every stage 2 route for each wrong role and no session, and fails if a route is missing from it (5). |
| A resident sees names of other residents. | No stage 2 route allows residents. | Resident gets 403 on every stage 2 route and the body contains no seeded name (5). |
| An educator does set-up work, or an administrator marks attendance. | Set-up routes are administrator-only, check routes educator-only. | 403 and unchanged rows for each (5); also per-route tests in 2 and 3. |
| A forged field picks the room, educator, time or date. | Resident loaded by ID, room from the database, educator from the session, time from the server clock, date checked against the clock; other body fields ignored. | Forged `roomId`, `markedBy` and `markedAt` fields have no effect; a post for a date two days ago gets 404 (3). |
| Two educators overwrite each other. | Version per mark, row lock, `ON CONFLICT DO NOTHING`. | Twenty parallel posts with `version=0` for one resident: one saved, the rest 409 or unchanged, one row, version 1; a stale correction gets 409 (3). |
| A mark is changed after the check closed. | Date checked on the server at the time of the post. | Correction at 06:00 refused with 409 and no audit entry; DST nights; midnight crossing (3). |
| A correction hides who made the first mark. | `attendance.corrected` stores the old state and `previousMarkedBy`. | Details asserted (3). |
| A resident's own report shown as verified. | Stage 2 has no residents' reports; every mark row has `marked_by` pointing to an educator. | Covered by the access tests; stage 3 adds the source. |
| Names in logs or error pages. | Logger keeps route pattern and status only; unique violations on rooms are caught and turned into 400; the error handler logs no request data. | Captured log after set-up, marks, a conflict, a correction and a forced error contains no first, family or room name (5). |
| Names or room names in audit entries. | Details hold IDs, dates, states and codes only. | Every audit row written by the stage 2 tests is checked for seeded names (5). |
| XSS through names or room names. | Validation pattern and Eta's escaping. | A name with `<` is refused; a room name `<b>x</b>` is rendered escaped (2). |
| Unlinked resident accounts. | The account form can still create role resident without a resident record; such an account appears in the account list but not in the check. The resident form is the documented way. | Covered by existing tests; noted in the README by group 2. |
| A resident record linked to a staff account. | Database trigger checks the account's role. | Insert with an educator's ID fails (1). |
| Phones left logged in on the check. | Stage 1's 30-minute idle timeout and `no-store` pages. Use of own phones is for management (proposal 7). | Existing session tests. |
| Read access is not audited. | Waits for the data protection officer's decision (proposal 6). Adding it later means one `recordAudit` call per page with a rate limit like `recordRefusal`. | — |
| Wrong time zone data in the Node build. | Test asserts `Intl` resolves `Europe/Vienna` and the reference instants in section 3. | (1) |

Trade-offs:

- One page per room means more page loads than one long list, but each page is small and the reload always lands at the tapped resident.
- The overview is computed on every request rather than stored, so it is always consistent with the marks.

## Migration Plan

`npm run migrate` applies `0003_rooms_residents_check.sql`, which only adds tables and widens the audit action list; stage 1 data is unaffected. Rolling back on staging means restoring the database; there is no real data before the owner allows it.

## Open Questions

None that change the specs or the tasks. The items in the proposal's "Needed from the owner" are decisions for the owner and management.
