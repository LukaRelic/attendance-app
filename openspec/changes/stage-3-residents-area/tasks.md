# Tasks

Each group is one issue and one pull request. Read `proposal.md`, `design.md` and `specs/` first; section numbers below refer to `design.md`. No group adds a dependency, and there is no project setup. Use invented names only.

## 1. Only administrators reset passwords and see the account list

Agent: copilot
Depends on: none

- [ ] 1.1 Change `GET /accounts` and `POST /accounts/:id/password-reset` to `access: ['administrator']`, make `canResetPassword` allow only an administrator resetting another account, and make `visibleRoles` return no roles for non-administrators (design section 10); verify by updating `test/unit/can-reset-password.test.ts` so every educator and resident case is false and administrator cases for other accounts are true
- [ ] 1.2 Show the account list link on the start page to administrators only; verify by an HTTP test that administrators see it and educators and residents don't
- [ ] 1.3 Rewrite the existing tests that expect an educator to reset a resident's password or list accounts (`test/http/accounts.test.ts`, `test/http/accounts-refusals.test.ts`, `test/e2e/login.test.ts` and any other the search finds) to expect 403, so they keep checking the same targets; verify that an educator gets 403 for a resident, educator and administrator target with the password, temporary password state and sessions unchanged and `access.denied` recorded, and that an educator gets 403 on `GET /accounts` with no account data in the page
- [ ] 1.4 Verify by HTTP tests that an administrator still resets a resident's and an educator's password (temporary password shown once, `Cache-Control: no-store`, sessions ended, `password.reset` with the administrator as actor) and is refused on their own account, also with a forged field naming another account
- [ ] 1.5 Add one sentence to `README.md` that only administrators reset passwords, which reverses the stage 1 decision; run `npm run check` and verify it passes

## 2. Reports table, time helpers and report repository

Agent: claude
Depends on: none

- [ ] 2.1 Add `migrations/0004_presence_reports.sql` exactly as in design section 2; verify by database tests that a state other than `left` or `returned` and a null time are rejected, that a report for an unknown resident fails, that UPDATE, DELETE and TRUNCATE on `presence_reports` raise an error and leave the rows unchanged, and that `migrate` applies the file once
- [ ] 2.2 Add `presence.reported_after_reset` and `presence.rate_limited` to `AuditAction` in `src/audit/audit.ts`; verify by a database test that `recordAudit` stores both and still rejects an unknown action
- [ ] 2.3 Add `viennaInstant`, `checkWindow` and `formatWeekdayDate` to `src/check/check-day.ts` (section 3); verify by unit tests that 06:00 and 00:00 Vienna time map to the right UTC instants in winter, in summer and on both 2027 daylight saving nights, that `checkWindow('2027-03-27')` ends at 04:00 UTC on 28 March, and that `formatWeekdayDate` gives `Mo., 11.01.` for 11 January 2027 at 17:00 Vienna time
- [ ] 2.4 Add `src/presence/repository.ts` with the signatures and the `storeReport` steps in section 4; verify by database tests with a fixed clock that a first report is stored with the clock's time, a repeat of the latest state returns `unchanged` and stores nothing, an account without a resident record returns `no_resident`, and `listReportsSince` and `findLatestReport` return only that resident's reports, newest first
- [ ] 2.5 Add the concurrency guarantees; verify by a database test that twenty `storeReport` calls with `left` for one resident at the same moment store exactly one report, and that a `storeReport` and an `applyMark` for the same resident at the same moment both succeed without waiting on each other and leave the mark unchanged
- [ ] 2.6 Add the rate limit (section 4, step 3); verify by database tests that 30 state changes within an hour are stored, the 31st returns `rate_limited` and stores nothing, repeats never count, 50 refused calls within 15 minutes write one `presence.rate_limited` entry with only the resident ID in its details, and a change one hour after the oldest of the 30 is stored
- [ ] 2.7 Add the after-reset entry (section 5); verify by database tests that after a `password.reset` entry the first stored report writes one `presence.reported_after_reset` with `resetByUserId` and the next reports write none, that a second reset leads to a second entry, that a repeat stores nothing and writes nothing, and that a resident without a reset gets no entry
- [ ] 2.8 Add `src/presence/labels.ts` and `src/i18n/de/presence.json` with only `states.left` and `states.returned` (section 8); verify `npm run check` passes, including the unused-key test

## 3. Residents' area

Agent: claude
Depends on: 1, 2

- [ ] 3.1 Add `src/presence/routes.ts` with `GET /me` and `POST /me/report`, register it in `buildApp`, and add `src/views/me.eta` and the keys in `presence.json` (design sections 6 to 8); verify by HTTP tests that a resident without reports sees "Noch keine Meldung" and both buttons, that "Ich gehe" stores a report and redirects to `/me`, which shows "außer Haus", "selbst gemeldet" and the time, that `/me` has `Cache-Control: no-store` and no `<script>`, that an unknown or missing state gets 400 and stores nothing, and that an extra text field is stored nowhere
- [ ] 3.2 Implement the status rule (section 7); verify by HTTP tests with the injected clock that a newer report beats a mark, that a newer mark shows "anwesend" and "von Erzieher/in bestätigt" without the educator's username, that "Ich bin zurück" is never shown as "anwesend" or as confirmed, that at 06:00 the next morning yesterday's mark is no longer shown, and that reports at 23:50 and 06:10 are both stored and the page at 06:15 shows the 06:10 report
- [ ] 3.3 Implement the 7-day history; verify by an HTTP test on 15 March that reports at 00:00 Vienna time on 9 March are listed and at 23:59 on 8 March are not, newest first with weekday, date and time, that both rows still exist in the database, and that resident A's page shows no report, name or room of resident B
- [ ] 3.4 Verify by HTTP tests that a report with forged `residentId`, `userId` and `reportedAt` fields in the body or query stores a report only for the logged-in resident with the server's time, and that resident B's reports and page are unchanged
- [ ] 3.5 Verify by HTTP tests that two "Ich gehe" posts at the same moment store one report and both redirect to `/me`, and that a report and an educator's mark posted at the same moment are both saved, the mark keeps its state, version and educator, and the check still counts the resident as marked
- [ ] 3.6 Verify by HTTP tests that 30 changes within an hour succeed, the 31st gets 429 with the German message and stores nothing, and many refused requests write one `presence.rate_limited` entry
- [ ] 3.7 Verify by an HTTP test that an administrator resets a resident's password, the resident logs in, changes the password and stores three reports, and exactly one `presence.reported_after_reset` entry exists with the administrator's account ID in `resetByUserId` and no name or password
- [ ] 3.8 Add the start-page link "Mein Status" for residents only and the `.report-button` styles in `src/public/app.css` (section 7); verify by HTTP tests that residents see the link and educators and administrators don't, and by a test that the stylesheet gives `.report-button` a minimum height and width of at least 44px

## 4. Self-reports in the educators' check

Agent: copilot
Depends on: 2

- [ ] 4.1 Add `latestReport` to `listRoomMarks` and `listCheckOverview` in `src/check/repository.ts` (design section 9); verify by database tests that it is the newest report per resident whatever its age, and null for residents without reports
- [ ] 4.2 Show the report line in each row of the room page and add the `check.report.*` keys (sections 8 and 9); verify by HTTP tests that a report from inside the displayed check shows "selbst gemeldet: außer Haus, 19:30", an older one also shows `Mo., 11.01.`, a resident without a report shows no line, a resident who reported "Ich bin zurück" is still not yet checked with both buttons, and the last closed check shows the line read-only
- [ ] 4.3 Split absent residents on the overview and show the report line for unchecked residents (section 9); verify by HTTP tests that an absent resident without a report and one whose latest report is "zurück" are listed under "abwesend, ohne Meldung", that one whose latest report is "außer Haus" is listed under "abwesend, selbst gemeldet außer Haus" with the report time, that the first group comes before the second, that the absent count includes both, and that a room where every resident only reported is not fully checked
- [ ] 4.4 Verify that `test/http/check-scale.test.ts` still passes with a report for half of the 200 residents added to its data, and run `npm run check`

## 5. Access, privacy and browser checks across stage 3

Agent: claude
Depends on: 1, 3, 4

- [ ] 5.1 Add `test/http/stage3-access.test.ts` (design section 11); verify it asserts 403, no new report and `access.denied` for administrators and educators on `GET /me` and `POST /me/report`, 303 or 401 without a session, fails when a route under `/me` is missing from its table, and asserts 403 for a resident on every registered route whose access rule doesn't include `resident`
- [ ] 5.2 Extend the privacy tests (the pattern of `test/http/stage2-privacy.test.ts`); verify that after reports, a rate-limit refusal and the after-reset entry, no captured log line, error page or audit entry contains a seeded name, room name, password or session token, and that audit details for reports contain only internal IDs
- [ ] 5.3 Add `test/e2e/me.test.ts` with the existing `playwright-core` helpers at 390 × 844; verify that a resident logs in, opens "Mein Status", sees "Noch keine Meldung", taps "Ich gehe" and then "Ich bin zurück" and sees each saved as "selbst gemeldet" with the history newest first, that the page has no horizontal scrolling and both buttons are at least 44 × 44 CSS pixels, and that `test/e2e/check.test.ts` still passes
- [ ] 5.4 Run `npm run check` and fix anything stage 3 broke; verify it passes and record in the handoff note that the proposal's "Needed from the owner" items 1–6 are still open

## Workflow follow-up

- Management or the data protection officer decide items 1–6 of the proposal's "Needed from the owner" before any real data is used.
- Archive the change after all groups are merged and the owner has tried the result.
