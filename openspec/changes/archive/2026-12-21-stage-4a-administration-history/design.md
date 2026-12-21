# Design

## Context

See `proposal.md` for why. Stages 1–3 built accounts, sessions, CSRF, the route access rules (`src/http/access.ts`), the audit log with `recordAudit` and `recordRefusal` (`src/audit/audit.ts`), rooms and residents (`src/rooms/`, `src/residents/`), the 8 p.m. check (`src/check/`) and the residents' area (`src/presence/`). Every route declares `config.access`. Wrong roles get 403 and one `access.denied` entry per 15 minutes. The clock is injected as `now: () => Date` in `buildApp` and `buildTestApp`. The check's time zone logic lives in `src/check/check-day.ts`. Text comes from `src/i18n/de/<namespace>.json` through `t('<namespace>.<key>')`, and a test fails on unused keys. Pages are Eta templates without scripts. Each test file gets its own schema through `test/helpers/db.ts`.

Seven agents build this plan, in parallel where they can. The sections below fix every name they share. "Group N" refers to `tasks.md`.

## Goals / Non-Goals

**Goals:**
- Every rule in `specs/` is enforced on the server, and the tests listed in `tasks.md` cover it.
- Deactivation, role changes and the last-administrator rule are safe under simultaneous requests.
- Corrections and excused ranges are stored so that history can show them, and the database refuses to change or delete them.

**Non-Goals:**
- No retention, deletion, export or database user split. Those belong to stage 4b. The new tables get the same append-only triggers as `presence_reports`, and 4b will relax them under a retention rule.
- No new way to identify people. History, absences and corrections use the existing internal IDs.
- No change to how first marks, repeats, conflicts or the 06:00 close work.

## Decisions

### 1. No new dependency

Everything uses Fastify, `pg`, Eta and the existing `playwright-core`.

### 2. Database: `migrations/0005_administration_history.sql` (group 1)

```sql
-- Deactivation (proposal: 1a). NULL means active.
ALTER TABLE users ADD COLUMN deactivated_at timestamptz;

-- A resident record must keep a resident account. Other role changes are
-- allowed here; the application limits them to educator <-> administrator.
CREATE FUNCTION users_keep_resident_role() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.role <> 'resident' AND EXISTS (SELECT 1 FROM residents WHERE user_id = NEW.id) THEN
    RAISE EXCEPTION 'accounts of resident records must keep the resident role'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER users_keep_resident_role
BEFORE UPDATE OF role ON users
FOR EACH ROW EXECUTE FUNCTION users_keep_resident_role();

-- Corrections (5a). Append-only.
CREATE TABLE attendance_corrections (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  check_date date NOT NULL,
  resident_id uuid NOT NULL REFERENCES residents (id) ON DELETE RESTRICT,
  from_state text NOT NULL CHECK (from_state IN ('present', 'absent')),
  to_state text NOT NULL CHECK (to_state IN ('present', 'absent')),
  reason text NOT NULL CHECK (reason IN ('mistap', 'returned_later', 'other')),
  previous_marked_by uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  corrected_by uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  corrected_at timestamptz NOT NULL,
  CHECK (from_state <> to_state)
);
CREATE INDEX attendance_corrections_date_idx
  ON attendance_corrections (check_date, corrected_at, id);

CREATE FUNCTION reject_attendance_correction_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'attendance_corrections is append-only';
END;
$$;
CREATE TRIGGER attendance_corrections_reject_update_delete
BEFORE UPDATE OR DELETE ON attendance_corrections
FOR EACH ROW EXECUTE FUNCTION reject_attendance_correction_mutation();
CREATE TRIGGER attendance_corrections_reject_truncate
BEFORE TRUNCATE ON attendance_corrections
FOR EACH STATEMENT EXECUTE FUNCTION reject_attendance_correction_mutation();

-- Excused absences (4a). Only the cancellation may be set, once.
CREATE TABLE excused_absences (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  resident_id uuid NOT NULL REFERENCES residents (id) ON DELETE RESTRICT,
  first_date date NOT NULL,
  last_date date NOT NULL,
  created_by uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL,
  cancelled_by uuid REFERENCES users (id) ON DELETE RESTRICT,
  cancelled_at timestamptz,
  CHECK (last_date >= first_date),
  CHECK (last_date - first_date <= 30),
  CHECK ((cancelled_by IS NULL) = (cancelled_at IS NULL))
);
CREATE INDEX excused_absences_resident_idx
  ON excused_absences (resident_id, first_date, last_date);

CREATE FUNCTION guard_excused_absence_update() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.cancelled_at IS NOT NULL
     OR NEW.cancelled_at IS NULL
     OR (NEW.id, NEW.resident_id, NEW.first_date, NEW.last_date, NEW.created_by, NEW.created_at)
        IS DISTINCT FROM
        (OLD.id, OLD.resident_id, OLD.first_date, OLD.last_date, OLD.created_by, OLD.created_at)
  THEN
    RAISE EXCEPTION 'excused_absences can only be cancelled, once';
  END IF;
  RETURN NEW;
END;
$$;
CREATE FUNCTION reject_excused_absence_delete() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'excused_absences can not be deleted';
END;
$$;
CREATE TRIGGER excused_absences_guard_update
BEFORE UPDATE ON excused_absences
FOR EACH ROW EXECUTE FUNCTION guard_excused_absence_update();
CREATE TRIGGER excused_absences_reject_delete
BEFORE DELETE ON excused_absences
FOR EACH ROW EXECUTE FUNCTION reject_excused_absence_delete();
CREATE TRIGGER excused_absences_reject_truncate
BEFORE TRUNCATE ON excused_absences
FOR EACH STATEMENT EXECUTE FUNCTION reject_excused_absence_delete();

ALTER TABLE audit_log DROP CONSTRAINT audit_log_action_check;
ALTER TABLE audit_log ADD CONSTRAINT audit_log_action_check CHECK (action IN (
  'account.bootstrapped', 'account.created', 'password.reset', 'password.changed',
  'password.change_failed', 'password.rate_limited',
  'login.succeeded', 'login.failed', 'login.rate_limited', 'logout', 'access.denied',
  'room.created', 'resident.created', 'resident.moved', 'attendance.corrected',
  'presence.reported_after_reset', 'presence.rate_limited',
  'account.deactivated', 'account.reactivated', 'account.role_changed',
  'room.updated', 'resident.renamed', 'absence.excused', 'absence.cancelled',
  'history.viewed'));
```

Choices made here:
- Deactivation is a timestamp on `users`, not a status column. It answers "since when", which history needs (section 9), and stores nothing else. Who deactivated an account is in the audit log.
- The role trigger only protects the link between resident records and resident accounts. It deliberately lets an educator without a resident record become a resident in the database, because `test/http/access.test.ts` does that to prove that roles are read on every request. The application never offers that change.
- The 31-day limit is also a database `CHECK` (`last_date - first_date <= 30`), so a bug in the form can't save a longer range.
- An exclusion constraint against overlapping ranges would need the `btree_gist` extension, which the application's database user may not be allowed to create. Overlaps are checked in the transaction under a lock instead (section 8).
- `bigint` IDs come back from `pg` as strings. Code uses `string` for `attendance_corrections.id` and `excused_absences.id`.

### 3. Shared helpers (group 1)

`src/audit/audit.ts`: add the eight new actions to `AuditAction`, in the order of the SQL list.

`src/residents/repository.ts`: add

```ts
/** Like findResidentById, but null when the resident's account is deactivated. */
export function findActiveResidentById(db: Queryable, id: string): Promise<Resident | null>;
```

It is `findResidentById` with `AND users.deactivated_at IS NULL`. Groups 3, 4 and 5 use it wherever a deactivated resident must answer 404.

### 4. Account changes: `src/accounts/administration.ts` (group 2)

`Account` in `src/accounts/repository.ts` gains `deactivatedAt: Date | null`, and every `SELECT` on `users` there returns it. `listAccounts` returns `deactivatedAt` too.

```ts
export type AccountChangeResult =
  | { kind: 'changed'; target: { id: string; role: Role } }
  | { kind: 'unchanged' }
  | { kind: 'not_found' }
  | { kind: 'own_account' }
  | { kind: 'actor_inactive' }
  | { kind: 'target_deactivated' }
  | { kind: 'invalid_role' }
  | { kind: 'last_administrator' };

/** The request's method and route pattern, for the access.denied entry. */
export interface RefusalContext { method: string; route: string }

export function deactivateAccount(pool: Pool, input: { actorId: string; targetId: string; now: Date; refusal: RefusalContext }): Promise<AccountChangeResult>;
export function reactivateAccount(pool: Pool, input: { actorId: string; targetId: string; refusal: RefusalContext }): Promise<AccountChangeResult>;
export function changeRole(pool: Pool, input: { actorId: string; targetId: string; role: string; refusal: RefusalContext }): Promise<AccountChangeResult>;
```

Each runs in one transaction, in this order:

1. If `targetId === actorId`, call `recordRefusal` with `access.denied`, the actor, the target and `details: refusal`, as the reset route does, and return `own_account`.
2. Lock every active administrator: `SELECT id FROM users WHERE role = 'administrator' AND deactivated_at IS NULL ORDER BY id FOR UPDATE`. Every account change takes this lock first and in the same order, so two changes run one after the other and can't deadlock. In READ COMMITTED, a request that waited sees the rows as the first one left them.
3. If the actor isn't in that list, return `actor_inactive`.
4. Lock the target: `SELECT id, role, deactivated_at FROM users WHERE id = $1 FOR UPDATE`. No row: `not_found`.
5. Apply the rules:
   - `deactivateAccount`: already deactivated means `unchanged`. If the target is an active administrator and the list from step 2 has only one entry, return `last_administrator`. Otherwise set `deactivated_at = now`, `updated_at = now()`, delete the target's sessions and write `account.deactivated` with `{ role }`.
   - `reactivateAccount`: already active means `unchanged`. Otherwise set `deactivated_at = NULL`, `updated_at = now()` and write `account.reactivated` with `{ role }`. Nothing else changes, and the password stays.
   - `changeRole`: `role` must be `educator` or `administrator`, and the target's current role must be one of them. Otherwise return `invalid_role`. A deactivated target means `target_deactivated`. The same role means `unchanged`. Demoting an administrator when the list from step 2 has only one entry means `last_administrator`. Otherwise update `role` and `updated_at`, delete the target's sessions and write `account.role_changed` with `{ from, to }`.

Because of steps 1 and 3, `last_administrator` can only happen in a race, but it is still checked.

`deactivated_at` takes the injected clock (`now`), like `marked_at`, so tests can control it. `registerAccountRoutes` gets `now` from `buildApp`.

### 5. Account routes and list (group 2)

| Route | Access | Body |
|---|---|---|
| `POST /accounts/:id/deactivate` | `['administrator']` | `_csrf` |
| `POST /accounts/:id/reactivate` | `['administrator']` | `_csrf` |
| `POST /accounts/:id/role` | `['administrator']` | `role` (string, maxLength 32), `_csrf` |

Responses: `changed` and `unchanged` give 303 to `/accounts`. An ID that isn't a UUID, or `not_found`, gives 404 with `accounts.not_found.*`. `own_account` and `actor_inactive` give 403 with `common.forbidden.*`. `target_deactivated` and `last_administrator` give a 409 error page. A body that fails the schema, or `invalid_role`, gives a 400 error page. Every other body field is ignored.

`POST /accounts/:id/password-reset` additionally answers 409 with an error page when the target is deactivated, without calling `issueTemporaryPassword` (inside the existing transaction, after the `canResetPassword` check).

`src/views/accounts.eta` gets a status column ("aktiv" or "deaktiviert"). For other accounts: an active one gets the reset button, a "Deaktivieren" button and, for educators and administrators, a role form (a `select` with the two roles, preselected, and a submit button). A deactivated account gets only "Reaktivieren". The own account keeps "Eigenes Konto" and no buttons. Each button is its own plain form with `_csrf`.

Group 2 adds its keys to `src/i18n/de/accounts.json` under `list.*` and a new `errors.*` group. It chooses the key names itself.

### 6. Login and sessions (group 2)

- `loadSession` in `src/auth/sessions.ts` adds `AND u.deactivated_at IS NULL` to its `WHERE`. A leftover session is then treated like no session.
- In `POST /login`, the existing locking query becomes `SELECT deactivated_at FROM users WHERE id = $1 AND password_hash = $2 FOR UPDATE`. No row gives `'credentials'` as before. A non-null `deactivated_at` gives `'deactivated'` before the temporary-password step. The handler then calls `fail('deactivated', account.id)`, which writes `login.failed` with `{ reason: 'deactivated' }` and renders the generic 401 message. The reserved attempt is not forgiven, so it counts towards the limits.
- The check comes after the password has been verified, so the response time is the same as for a wrong password, and the visitor learns nothing about the account.
- `create-admin` and `recover-admin` stay as they are. `create-admin` still refuses when any administrator exists, deactivated or not. `recover-admin` on a deactivated administrator issues a temporary password that can't be used until another administrator reactivates the account. That is acceptable, because the last-administrator rule means one active administrator always exists.

### 7. Room and resident forms (group 3)

`src/rooms/repository.ts`:

```ts
export type UpdateResult = { kind: 'updated' } | { kind: 'unchanged' } | { kind: 'not_found' };
/** Throws RoomNameTakenError or RoomPositionTakenError like createRoom. */
export function updateRoom(db: Queryable, id: string, input: { name: string; position: number }): Promise<UpdateResult>;
```

`src/residents/repository.ts`:

```ts
/** not_found also for a deactivated resident. */
export function renameResident(client: PoolClient, id: string, input: { firstName: string; familyName: string }):
  Promise<{ kind: 'renamed'; userId: string } | { kind: 'unchanged' } | { kind: 'not_found' }>;
```

Both lock their row (`FOR UPDATE`) and compare it with the new values before updating. `renameResident` sets `updated_at = now()`.

| Route | Access | Body |
|---|---|---|
| `POST /rooms/:id` | `['administrator']` | `name` (maxLength 200), `position` (maxLength 10), `_csrf` |
| `POST /residents/:id/name` | `['administrator']` | `firstName`, `familyName` (maxLength 200 each), `_csrf` |

- Validation reuses `normalizeRoomName`, `isValidRoomName`, `parsePosition`, `normalizeName` and `isValidName`.
- A success or an unchanged result gives 303 to `/rooms`. Invalid input or a taken name or position re-renders `/rooms` with 400 and a German error, like the create form. An unknown room or resident ID, a deactivated resident or an ID that isn't a UUID gives 404.
- Audit: `room.updated` with `{ roomId }` and no target. `resident.renamed` with the resident's account as target and `{ residentId }`. Both are written only for `updated`/`renamed`, in the same transaction.
- `listResidentsByRoom` joins `users` with `users.deactivated_at IS NULL`. The move route uses `findActiveResidentById` in place of `findResidentById`, so a deactivated resident answers 404. `moveResident` is unchanged.
- `src/views/rooms.eta`: each room gets a form with its name and position prefilled, and each resident a form with their names prefilled, next to the existing move form. Keys go in `rooms.json` and `residents.json`, under names group 3 chooses.
- `test/http/stage2-access.test.ts` lists every route under `/rooms` and `/residents`, so group 3 adds both new routes to its `ROUTES` table with `allowed: 'administrator'` and the expected status 303.

### 8. Excused absences: `src/absences/` (group 5)

`src/check/check-day.ts` gets one helper, which group 6 also uses:

```ts
/** The date if `value` is YYYY-MM-DD and a real calendar date, otherwise null. */
export function parseCheckDate(value: string): CheckDate | null;
```

`src/absences/repository.ts`:

```ts
export const MAX_RANGE_DAYS = 31;

export interface ExcusedAbsence {
  id: string;
  residentId: string;
  firstDate: CheckDate;
  lastDate: CheckDate;
}

export type RangeProblem = 'in_past' | 'reversed' | 'too_long';
/** Pure check: first >= openDate, last >= first, at most 31 dates. */
export function validateRange(first: CheckDate, last: CheckDate, openDate: CheckDate): RangeProblem | null;

export type RecordResult =
  | { kind: 'recorded'; id: string }
  | { kind: 'overlap' }
  | { kind: 'resident_not_found' };
export function recordAbsence(pool: Pool, input: {
  residentId: string; firstDate: CheckDate; lastDate: CheckDate; actorId: string; now: Date;
}): Promise<RecordResult>;

export type CancelResult =
  | { kind: 'cancelled'; residentId: string }
  | { kind: 'unchanged'; residentId: string }
  | { kind: 'started'; residentId: string }
  | { kind: 'not_found' };
export function cancelAbsence(pool: Pool, input: {
  absenceId: string; actorId: string; openDate: CheckDate; now: Date;
}): Promise<CancelResult>;

/** Ranges not cancelled with last_date >= openDate, by first_date. */
export function listCurrentAndUpcoming(db: Queryable, residentId: string, openDate: CheckDate): Promise<ExcusedAbsence[]>;
```

`recordAbsence` runs in one transaction:
1. `SELECT residents.id, residents.user_id FROM residents JOIN users ON users.id = residents.user_id WHERE residents.id = $1 AND users.deactivated_at IS NULL FOR NO KEY UPDATE OF residents`. No row: `resident_not_found`. This lock makes two records for one resident run one after the other. It is the same lock `storeReport` takes, so a report and a record may wait for each other for a few milliseconds. Neither waits for a mark.
2. If a range that isn't cancelled overlaps (`first_date <= $last AND last_date >= $first`), return `overlap`.
3. Insert with `created_by = actorId` and `created_at = now`.
4. Write `absence.excused` with the resident's account as target and `{ residentId, absenceId, firstDate, lastDate }`.

`cancelAbsence` locks the range with `FOR UPDATE`. A missing range, or one whose resident is deactivated, gives `not_found`. Already cancelled gives `unchanged`. `first_date <= openDate` gives `started`. Otherwise it sets `cancelled_by` and `cancelled_at = now` and writes `absence.cancelled` with `{ residentId, absenceId }`.

`src/absences/routes.ts`, `registerAbsenceRoutes(app, { pool, now })`, registered in `buildApp`:

| Route | Access | Behaviour |
|---|---|---|
| `GET /absences/residents/:residentId` | `['educator', 'administrator']` | Page `absences.eta` |
| `POST /absences/residents/:residentId` | `['educator', 'administrator']` | Body `firstDate`, `lastDate` (maxLength 10 each), `_csrf` |
| `POST /absences/:absenceId/cancel` | `['educator', 'administrator']` | Body `_csrf` |

- `openDate = openCheckDate(now())`, taken when the request is handled.
- The resident comes from `findActiveResidentById`. Unknown, deactivated or not a UUID gives 404. `:absenceId` must match `/^\d{1,18}$/`, otherwise 404.
- Posting a range: a date that `parseCheckDate` rejects, or a problem from `validateRange`, re-renders the page with 400 and a German message for that problem. `overlap` does the same with its own message. `recorded` gives 303 to the resident's absences page.
- Cancelling: `cancelled` and `unchanged` give 303 to `/absences/residents/<residentId>`. `started` gives a 409 error page. `not_found` gives 404.
- The page shows "{familyName}, {firstName}", the room name, each listed range as "{formatDate(first)} bis {formatDate(last)}", a cancel form for ranges with `firstDate > openDate`, and a form with two `<input type="date">` fields. The back link goes to `/check/<openDate>/rooms/<roomId>` for educators and to `/rooms` for administrators.
- Text goes in a new `src/i18n/de/absences.json`.

### 9. Excused ranges in the check (group 5)

- `listRoomMarks` and `listCheckOverview` each gain `excusedUntil: CheckDate | null` per resident:
  `LEFT JOIN LATERAL (SELECT last_date FROM excused_absences WHERE resident_id = residents.id AND cancelled_at IS NULL AND first_date <= $1 AND last_date >= $1 LIMIT 1)`. Format `last_date` as `YYYY-MM-DD` (`to_char(last_date, 'YYYY-MM-DD')`), because `pg` turns `date` into a JavaScript `Date` at local midnight.
- Room page: a resident with `excusedUntil` gets the line `check.excused.until` ("entschuldigt bis {date}", with `formatDate`) in their row, whatever their state. Rows of the open check get a link `check.room.absences_link` ("Abwesenheit eintragen") to `/absences/residents/<id>`. The read-only last closed check has no link.
- Overview: absent residents with `excusedUntil` go only under `check.overview.absent_excused` ("abwesend, entschuldigt"), after the two existing groups. The others are split as before. Unchecked residents show the line too. The counts don't change.
- `src/views/rooms.eta`: each resident gets a link `rooms.list.absences_link` ("Abwesenheiten") to their absences page.

### 10. Check changes for deactivation and corrections (group 4)

- In `src/check/repository.ts`, every query that lists or counts residents (`listCheckOverview`, `listRoomMarks`, `roomHasUnchecked`, `findNextRoomWithUnchecked`) and the resident lookup in `applyMark` only include residents whose account is active. Join `users AS resident_user ON resident_user.id = residents.user_id AND resident_user.deactivated_at IS NULL`. The alias keeps it apart from the existing join on `marked_by`. In `listCheckOverview` the join goes inside the `LEFT JOIN` on residents, so empty rooms and rooms whose residents are all deactivated stay listed:
  `LEFT JOIN (residents JOIN users AS resident_user ON resident_user.id = residents.user_id AND resident_user.deactivated_at IS NULL) ON residents.room_id = rooms.id`.
- `applyMark` returns `resident_not_found` (404) for a deactivated resident.
- The closed-check branch of the mark route uses `findActiveResidentById`.
- In `applyMark`, after the `UPDATE` of a correction and before `recordAudit`, insert into `attendance_corrections` (`check_date`, `resident_id`, `from_state = current.state`, `to_state = input.state`, `reason`, `previous_marked_by = current.markedBy`, `corrected_by = input.educatorId`, `corrected_at = input.now`). It shares the transaction, so a failed audit write also removes the correction.
- No text or view change in this group.

### 11. History: `src/history/` (group 6)

`src/history/repository.ts`:

```ts
export interface HistoryResident {
  id: string;
  firstName: string;
  familyName: string;
  deactivated: boolean;
  mark: SavedMark | null;
  excusedUntil: CheckDate | null;
}
export interface HistoryRoom { id: string; name: string; position: number; residents: HistoryResident[] }
export function listHistory(db: Queryable, date: CheckDate): Promise<HistoryRoom[]>;

export interface HistoryCorrection {
  residentId: string;
  firstName: string;
  familyName: string;
  fromState: MarkState;
  toState: MarkState;
  reason: ReasonCode;
  previousMarkedByUsername: string;
  correctedByUsername: string;
  correctedAt: Date;
}
/** Ordered by corrected_at, id. */
export function listCorrections(db: Queryable, date: CheckDate): Promise<HistoryCorrection[]>;
```

- `listHistory` lists every room by position, with the residents in the room now. With `{ start, end } = checkWindow(date)`, it includes a resident if they have a mark on `date`, or if `residents.created_at < end` and (`users.deactivated_at IS NULL` or `users.deactivated_at >= start`). Residents are sorted like the check. `excusedUntil` uses the same lateral join as section 9.
- `residents.created_at` uses the database clock, while the tests' clock is injected. Tests that rely on the "created later" rule set `created_at` directly with an `UPDATE`. `residents` isn't append-only.

`src/history/routes.ts`, `registerHistoryRoutes(app, { pool, now })`, registered in `buildApp`:

| Route | Access | Behaviour |
|---|---|---|
| `GET /history` | `['educator']` | No `date` query: 303 to `/history/<lastClosedCheckDate>`. A `date` query that is valid and before the open check: 303 to `/history/<date>`. Anything else: 404. |
| `GET /history/:date` | `['educator']` | `parseCheckDate`, and the date must be before `openCheckDate(now())`. Otherwise 404 and no audit entry. |

- For a valid date, `recordAudit(pool, { action: 'history.viewed', actorUserId: user.id, details: { checkDate: date } })` runs before the page is built. If it fails, the request fails and nothing is shown. This uses `recordAudit`, not `recordRefusal`, so every view is recorded (decision 7a).
- `src/views/history.eta` shows the date (`formatDate`), "abgeschlossen" and the note that residents are grouped by their current room ("nach aktuellem Zimmer"), the counts, a `<form method="get" action="/history">` with one `<input type="date" name="date">`, links to the previous day and, if it is before the open check, to the next day, then the rooms with each resident's state (reuse `check.states.*` and `check.room.marked_by`), "deaktiviert" where it applies and "entschuldigt bis …", then the corrections (time, name, `check.states_inline.*` for old and new, `check.reasons.*`, previous and correcting educator). There are no other forms and no script.
- The start page gets a link `accounts.home.history_link` ("Verlauf") for educators, and the check overview gets one, `check.overview.history_link`. Other text goes in a new `src/i18n/de/history.json`.

### 12. Tests

- Database tests use `test/helpers/db.ts`, `facility.ts` and a fixed clock. Simultaneous requests use `Promise.all` from separate sessions or pool clients.
- To deactivate in tests before group 2's routes exist, set `users.deactivated_at` with SQL.
- `test/http/stage4a-access.test.ts` (group 7) follows `stage3-access.test.ts`, with an allowed-roles list per route. Its table holds every route added by this plan: the three `/accounts/:id/...` routes, `POST /rooms/:id`, `POST /residents/:id/name`, the three `/absences` routes and the two `/history` routes. It fails when a route under `/absences` or `/history` is missing from the table.
- Invented names only, for example `anna.verwaltung`, `erik.betreuer`, `lina.beispiel` and the rooms "Ahorn" and "Birke".

## Risks / Trade-offs

Security and privacy risks, how each is handled and where it is tested:

- [A deactivated person keeps working through an open session] → Deactivation deletes the sessions in the same transaction, and `loadSession` ignores deactivated accounts anyway. Tested with two devices and with a session row left in the database (group 2).
- [A deactivated person can tell from the login page that the account exists] → Same status, message and timing as a wrong password, checked after the password. Tested by comparing the responses (group 2).
- [All administrators lose access] → Nobody acts on their own account, the actor must still be active inside the transaction, and the active administrators are locked in a fixed order. Tested by two administrators deactivating, and demoting, each other at the same moment (group 2).
- [Escalating to administrator] → Only administrators change roles, the target is read from the database, and forged fields are ignored. Tested in `stage4a-access.test.ts` and with forged `role` and `targetRole` fields (groups 2 and 7).
- [A resident account turned into staff] → The application refuses role changes involving residents, and the database trigger refuses them for any account linked to a resident record. Tested in both places (groups 1 and 2).
- [Educators browse every resident's history] → Decided by 6a. Every view writes `history.viewed` with the educator and date. Whether that is enough is item 3 for the data protection officer. Tested by two views giving two entries (group 6).
- [Filling the audit log by reloading history] → Accepted. Only logged-in educators can do it, every entry names them, and 7a asks for one entry per view.
- [Absence data reveals a family's private plans] → Only dates are stored, with no reason. Residents see nothing, and only staff can open the page. Tested in `stage4a-access.test.ts` (group 7).
- [Wrong resident's absence recorded or cancelled] → Resident and range IDs come from the path and are loaded from the database, and every record and cancellation is audited. Tested with unknown, deactivated and forged IDs (group 5).
- [Corrections or ranges silently rewritten] → Database triggers allow no update except a single cancellation, and no delete. Tested with SQL (group 1).
- [Names in logs] → Audit details hold only IDs, dates, roles and codes. The privacy test pattern is extended in group 7.
- [History shows the current room, not the room on that date] → Accepted for the smallest version and said on the page heading ("nach aktuellem Zimmer"). Moves are in the audit log.
- [A resident deactivated and reactivated drops out of history for the period between] → Only the latest deactivation time is stored. Accepted. Marks always keep a resident listed.
- [Locks slow the check] → Account changes lock only `users` rows. Records of absences take the same short resident lock as reports. The 200-resident scale test still runs (group 4).
- [Swapping two rooms' positions fails on the unique constraint] → The administrator uses a free number first. The error message says so.

## Migration Plan

`npm run migrate` applies `0005` once. All existing accounts stay active (`deactivated_at` is NULL), and existing corrections stay in the audit log only. No backfill of `attendance_corrections` from the audit log is done, so history shows corrections from this stage on. Rollback means restoring the backup taken before the migration, as in earlier stages. The deployment is staging only, with invented data.

## Open Questions

None that change the specs, the approach or the task breakdown. The items in the proposal's "Needed from the owner" are for management or the data protection officer.
