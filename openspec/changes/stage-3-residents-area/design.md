# Design

## Context

See `proposal.md` for why. Stages 1 and 2 built accounts, sessions, CSRF, the route access rules (`src/http/access.ts`), the audit log with `recordAudit` and `recordRefusal` (`src/audit/audit.ts`), rooms, residents and the 8 p.m. check (`src/check/`). Every route declares `config.access`. Wrong roles get 403 and one `access.denied` entry per 15 minutes. The clock is injected as `now: () => Date` in `buildApp` and `buildTestApp`, and the check's time zone logic lives in `src/check/check-day.ts`. Text comes from `src/i18n/de/<namespace>.json` through `t('<namespace>.<key>')`, and a test fails on unused keys. Pages are Eta templates without scripts.

Five agents build this plan in parallel where they can. The sections below fix every name they share.

## Goals / Non-Goals

**Goals:**
- Residents report leaving and returning in one tap on a phone, and see their own status and their last 7 days.
- Educators see the latest report in the check without it ever counting as a mark.
- Only administrators reset passwords and list accounts.
- Every rule is enforced on the server and covered by tests listed in `tasks.md`.

**Non-Goals:**
- No retention job, export or deletion of reports (stage 4).
- No history of reports for educators beyond the latest one per resident.
- No change to how marks are saved, versioned or corrected.

## Decisions

### 1. No new dependency

Everything uses Fastify, `pg`, Eta and the existing `playwright-core`. Nothing is installed.

### 2. Database: `migrations/0004_presence_reports.sql`

```sql
CREATE TABLE presence_reports (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  resident_id uuid NOT NULL REFERENCES residents (id) ON DELETE RESTRICT,
  state text NOT NULL CHECK (state IN ('left', 'returned')),
  reported_at timestamptz NOT NULL
);
CREATE INDEX presence_reports_resident_idx
  ON presence_reports (resident_id, reported_at DESC, id DESC);

CREATE FUNCTION reject_presence_report_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'presence_reports is append-only';
END;
$$;
CREATE TRIGGER presence_reports_reject_update_delete
BEFORE UPDATE OR DELETE ON presence_reports
FOR EACH ROW EXECUTE FUNCTION reject_presence_report_mutation();
CREATE TRIGGER presence_reports_reject_truncate
BEFORE TRUNCATE ON presence_reports
FOR EACH STATEMENT EXECUTE FUNCTION reject_presence_report_mutation();

ALTER TABLE audit_log DROP CONSTRAINT audit_log_action_check;
ALTER TABLE audit_log ADD CONSTRAINT audit_log_action_check CHECK (action IN (
  'account.bootstrapped', 'account.created', 'password.reset', 'password.changed',
  'password.change_failed', 'password.rate_limited',
  'login.succeeded', 'login.failed', 'login.rate_limited', 'logout', 'access.denied',
  'room.created', 'resident.created', 'resident.moved', 'attendance.corrected',
  'presence.reported_after_reset', 'presence.rate_limited'));
```

- The stored states are `left` ("Ich gehe") and `returned` ("Ich bin zurück"). They are deliberately not `present` and `absent`, so no code can mix a report up with a mark.
- There is no check date, no free text, no user ID and no IP address. The resident ID is enough, and the account is reached through `residents.user_id`.
- `reported_at` comes from the injected clock (`now()`), like `marked_at`. The tests need this for midnight, 06:00 and the 7-day boundary.
- Because the table is append-only, tests can't clean it up by deleting rows. They don't need to: `test/helpers/db.ts` already gives each test its own schema and drops it with `CASCADE`, as it does for `audit_log`.

### 3. Time helpers in `src/check/check-day.ts` (group 2)

Add these and nothing else:

```ts
/** The UTC instant of `hour`:00 Vienna time on `date`, across DST changes. */
export function viennaInstant(date: CheckDate, hour: number): Date;
/** The window of a check: [06:00 on date, 06:00 on date + 1) in Vienna. */
export function checkWindow(date: CheckDate): { start: Date; end: Date };
/** Short weekday and date in Vienna, for example "Mo., 11.01.". */
export function formatWeekdayDate(instant: Date): string;
```

`viennaInstant` tries the UTC offsets +01:00 and +02:00 and returns the one for which `viennaDateTime` gives back the same date and hour. 06:00 and 00:00 are never in a DST gap in Vienna.

### 4. Repository: `src/presence/repository.ts` (group 2)

```ts
export type ReportState = 'left' | 'returned';
export const REPORT_STATES: readonly ReportState[] = ['left', 'returned'];
export const REPORTS_PER_HOUR = 30;
export const HISTORY_DAYS = 7;

export interface PresenceReport { state: ReportState; reportedAt: Date }
export interface ResidentRef { id: string; userId: string }

export type ReportResult =
  | { kind: 'stored' }
  | { kind: 'unchanged' }
  | { kind: 'rate_limited' }
  | { kind: 'no_resident' };

export function findResidentByUserId(db: Queryable, userId: string): Promise<ResidentRef | null>;
export function storeReport(pool: Pool, input: { userId: string; state: ReportState; now: Date }): Promise<ReportResult>;
export function findLatestReport(db: Queryable, residentId: string): Promise<PresenceReport | null>;
/** Reports with reported_at >= since, newest first (reported_at DESC, id DESC). */
export function listReportsSince(db: Queryable, residentId: string, since: Date): Promise<PresenceReport[]>;
/** The resident's mark in one check, without the educator. */
export function findMarkForResident(db: Queryable, residentId: string, checkDate: CheckDate):
  Promise<{ state: 'present' | 'absent'; markedAt: Date } | null>;
```

`storeReport` runs in one transaction, in this order:

1. `SELECT id, user_id FROM residents WHERE user_id = $1 FOR NO KEY UPDATE`. If there is no row, return `no_resident`. This lock makes reports of one resident wait for each other, so two quick taps can't both insert. `FOR NO KEY UPDATE` doesn't conflict with the `KEY SHARE` lock that inserting an attendance mark takes on the same row, so a report never waits for a mark.
2. Read the latest report. If it has the same state, return `unchanged`.
3. Count reports with `reported_at > now - 1 hour`. If there are 30 or more, call `recordRefusal` with `presence.rate_limited` (actor: the resident's account, details `{ residentId }`) and return `rate_limited`. The refusal entry is part of this transaction. The route still answers 429 after the commit.
4. Insert the report.
5. Write the after-reset entry (section 5).
6. Return `stored`.

Repeats are checked before the limit, so they never count and never get 429.

### 5. First report after a password reset

Inside `storeReport`, after the insert and while the resident lock is held:

- Find the newest `password.reset` entry with `target_user_id` = the resident's account, ordered by `id DESC`.
- If there is one, check whether a `presence.reported_after_reset` entry for the same target has a higher `id`. If none does, write:

```ts
recordAudit(client, {
  action: 'presence.reported_after_reset',
  actorUserId: resident.userId,
  targetUserId: resident.userId,
  details: { residentId: resident.id, resetByUserId: reset.actor_user_id }
});
```

If the reset was written by a CLI command (`actor_user_id` is null), use `resetByLabel: <actor_label>` instead. That can only happen to administrators, so it is a fallback.

This uses audit IDs instead of comparing times, because `reported_at` comes from the injected clock and `occurred_at` from the database clock. It needs no new column on `users`. A repeat request stores nothing, so it writes no entry (spec scenario "Repeat after reset stores nothing"). Resets made before this stage is deployed are also covered, because the rule only reads the audit log.

### 6. Residents' routes: `src/presence/routes.ts` (group 3)

`registerPresenceRoutes(app, { pool, now })`, registered in `buildApp` next to the check routes.

| Route | Access | Behaviour |
|---|---|---|
| `GET /me` | `['resident']` | Status and history page `me.eta`, `Cache-Control: no-store` |
| `POST /me/report` | `['resident']` | Body schema: `state` (string, maxLength 16) and `_csrf`. Every other field is ignored. |

`POST /me/report` responses:
- `stored` or `unchanged`: 303 to `/me`.
- Invalid state: 400 error page with `presence.errors.invalid_state`.
- `rate_limited`: 429 error page with `presence.errors.rate_limited`.
- `no_resident`: 404 error page with `presence.errors.no_resident`.

`GET /me` also answers 404 with `presence.errors.no_resident` when the account has no resident record. That can only happen through manual database changes.

The resident is always `findResidentByUserId(pool, request.user.id)`. Neither route has a path parameter.

The start page (`src/views/home.eta`, `registerHomeRoute`) gets a link "Mein Status" to `/me` for residents only. Login still redirects to `/`, so there is no change to the auth code.

### 7. Residents' page content (group 3)

Status block, with `now = now()` and `date = openCheckDate(now)`:
- `report = findLatestReport`, `mark = findMarkForResident(resident, date)`.
- No report: show `presence.me.no_report` ("Noch keine Meldung"). Any mark is not shown, as the issue says ("before the first report").
- Otherwise show the newer of the two by time. If a report and a mark have exactly the same time, the mark is shown. The clock is injected, so this can happen in tests.
  - Report: `reportStateLabel(state)` ("außer Haus" / "zurück im Haus"), `presence.source.self` ("selbst gemeldet") and `formatTime`. Add `formatWeekdayDate` when the report's Vienna date isn't today.
  - Mark: `check.states.present` / `check.states.absent`, `presence.source.verified` ("von Erzieher/in bestätigt") and `formatTime`. There is never an educator username. The view model gets no username field at all.
- A mark from the last closed check is never read, so the page shows no mark after 06:00.

Below that are two forms, each a plain `POST /me/report` with `_csrf` and a hidden `state`. The buttons are `presence.actions.leave` ("Ich gehe") and `presence.actions.return` ("Ich bin zurück"), with class `report-button`. Both are always shown, because repeats are harmless.

History: `since = viennaInstant(addDays(viennaDateTime(now).date, -(HISTORY_DAYS - 1)), 0)`, so it covers today and the 6 previous Vienna calendar days. Each item shows `formatWeekdayDate`, `formatTime`, the state label and "selbst gemeldet". If the list is empty, show `presence.history.empty`.

`src/public/app.css`: `.report-button` gets `min-height: 44px; min-width: 44px` and full width on narrow screens (group 3 only).

### 8. Translations

- Group 2 creates `src/i18n/de/presence.json` with only `states.left` ("außer Haus") and `states.returned` ("zurück im Haus"). It also creates `src/presence/labels.ts` with `export function reportStateLabel(state: ReportState): string`, which uses both keys, so the unused-key test passes. Groups 3 and 4 get state labels only through `reportStateLabel`.
- Group 3 adds to `presence.json`: `me.title`, `me.heading`, `me.no_report`, `me.current`, `source.self`, `source.verified`, `actions.leave`, `actions.return`, `history.heading`, `history.empty`, `errors.invalid_state`, `errors.rate_limited` and `errors.no_resident`. It also adds `accounts.home.me_link` ("Mein Status") to `accounts.json`, next to the other start-page links.
- Group 4 adds to `src/i18n/de/check.json`: `check.report.line` ("selbst gemeldet: {state}, {time}"), `check.report.line_dated` ("selbst gemeldet: {state}, {date}, {time}"), `check.overview.absent_unreported` ("abwesend, ohne Meldung") and `check.overview.absent_reported_out` ("abwesend, selbst gemeldet außer Haus"). Group 4 doesn't touch `presence.json`.

### 9. Check pages (group 4)

- `listRoomMarks` and `listCheckOverview` in `src/check/repository.ts` each gain `latestReport: { state: 'left' | 'returned'; reportedAt: Date } | null` per resident, through `LEFT JOIN LATERAL (SELECT state, reported_at FROM presence_reports WHERE resident_id = r.id ORDER BY reported_at DESC, id DESC LIMIT 1)`. The index from section 2 serves this. 200 residents stay well inside the existing scale test.
- Report line: `check.report.line` when the report falls inside `checkWindow(displayedDate)`, otherwise `check.report.line_dated` with `formatWeekdayDate`. This applies to the open check and to the read-only last closed check.
- Room page: the line goes in every resident's row next to the buttons (or next to the saved state). There is nothing for residents without a report.
- Overview: absent residents with `latestReport?.state === 'left'` go under `absent_reported_out` with their report line. All other absent residents go under `absent_unreported`, which comes first. Unchecked residents show their report line. The counts are unchanged, and absent stays one number.
- No CSS change is needed. The report line is a plain `<span class="report">` with no new rule. Group 4 doesn't touch `app.css`.

### 10. Admin-only password resets and account list (group 1)

- `GET /accounts` and `POST /accounts/:id/password-reset` get `access: ['administrator']`. Educators are now refused by the access step, which records `access.denied` per route as for any other route.
- `canResetPassword` returns true only for an administrator and another account. `visibleRoles` returns `ROLES` for administrators and `[]` otherwise.
- The start page shows the account list link to administrators only.
- Existing tests that expect educators to reset residents or list them are rewritten to expect 403 and no change. This follows the spec change and does not weaken them. `test/unit/can-reset-password.test.ts` is updated to match.
- `README.md`: one sentence that only administrators reset passwords.

### 11. Tests

- Database tests (group 2) use `test/helpers/db.ts`, `facility.ts` and a fixed clock.
- HTTP tests (group 3 and 4) use `buildTestApp({ now })`. To simulate "at the same moment", send requests with `Promise.all` from separate sessions.
- `test/http/stage3-access.test.ts` (group 5) follows `stage2-access.test.ts`:
  - A table of every stage 3 route. It fails when a route under `/me` is missing from the table.
  - For administrators and educators on those routes: 403, no row in `presence_reports` and `access.denied` recorded.
  - It reads the registered routes from `printRoutes`, as stage 2 does, and asserts 403 for a resident on every route whose rule doesn't include `resident`.
- `test/e2e/me.test.ts` (group 5) follows `test/e2e/check.test.ts` with `launchBrowser` and `freePort`, at `{ width: 390, height: 844 }` with `isMobile` and `hasTouch`.
- Invented names only, for example `lina.beispiel`, `jonas.muster` and room "Ahorn".

## Risks / Trade-offs

Security and privacy risks, how each is handled and where it is tested:

- [A resident reads or changes another resident's reports] → The routes have no ID parameter. The resident comes from `request.user.id`, and the body schema reads only `state`. Tested with forged `residentId` and `userId` in the body and query (group 3), and with resident B's page staying unchanged.
- [Staff log in as a resident after resetting the password and report for them] → Only administrators can reset now. The first stored report after a reset writes `presence.reported_after_reset` with the resetter's ID. Whether that is enough is open item 5 for the data protection officer. Tested by reset → password change → three reports giving exactly one entry (group 3).
- [A self-report is mistaken for verified presence] → Separate table and separate state names (`left`/`returned`). The labels always say "selbst gemeldet". Reports never touch `attendance_marks`, and the check counts only marks. Tested on the residents' page, on the room page, by the overview counts and by "Room with only reports".
- [The educator's identity leaks to residents] → The residents' view model has no username field. A test checks that the page doesn't contain the educator's username.
- [Repeated taps or scripts flood the table, which can't be cleaned] → Repeats store nothing, there is a limit of 30 changes per hour, and refusals are recorded once per 15 minutes. Tested with 31 changes and with 50 refused requests giving one entry (groups 2 and 3).
- [Shared phones show the last resident's page] → `Cache-Control: no-store` on `/me` and the existing 30-minute idle timeout. What residents are told is open item 3. A test checks the header.
- [Personal data in logs] → Only internal IDs in audit details. The stage 2 log-privacy test pattern is extended in group 5 to check that report requests log no names.
- [Educators lose resets and may be locked out of helping residents] → Intended by #1. An administrator must be reachable. The README says so.
- [Old reports shown to educators reveal movement patterns] → The plan shows only the latest report, as #1 decided (6a). Whether that is allowed is open item 4.
- [Append-only table blocks a future retention rule] → Stage 4 adds a migration that allows deletion under a retention rule. This is open item 2.
- [A reset committing at the same moment as a report gets a lower audit ID than an already-written after-reset entry] → The reset ends all sessions first, so the report must come from a new login. The race needs a session that was valid before the reset commits, which is negligible. This is accepted.
- [Rate-limit or lock queries slow the check] → One indexed query per resident. Covered by the existing 200-resident scale test, which group 4 runs.

## Migration Plan

`npm run migrate` applies `0004` once. Rollback means restoring the database backup taken before the migration. There is no down migration, as in earlier stages. The deployment is staging only, with invented data.

## Open Questions

None that change the specs, the approach or the task breakdown. The six items in the proposal's "Needed from the owner" are for management or the data protection officer.
