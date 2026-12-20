import assert from 'node:assert/strict';
import test from 'node:test';
import { buildTestApp, createUser, login, postForm } from '../helpers/app.ts';
import { createTestResident, createTestRoom } from '../helpers/facility.ts';

const DATE = '2027-01-14';

void test('twenty educators marking one resident at the same moment save exactly one mark', async (t) => {
  const clock = { now: new Date('2027-01-14T19:00:00Z') };
  const testApp = await buildTestApp({ now: () => clock.now });
  t.after(() => testApp.close());
  const { app, pool } = testApp;

  const room = await createTestRoom(pool, 1, 'Ahorn');
  const resident = await createTestResident(pool, { roomId: room.id, familyName: 'Beispiel' });
  // A second resident keeps the room incomplete, so every success redirects to the room.
  await createTestResident(pool, { roomId: room.id, familyName: 'Muster' });

  const sessions = await Promise.all(Array.from({ length: 20 }, async (_, index) => {
    const educator = await createUser(pool, {
      username: `educator.${String(index + 1).padStart(2, '0')}`,
      role: 'educator'
    });
    return { educator, session: await login(app, educator.username, educator.password) };
  }));

  const states = sessions.map((_, index) => (index % 2 === 0 ? 'present' : 'absent'));
  const responses = await Promise.all(sessions.map(({ session }, index) =>
    postForm(app, `/check/${DATE}/residents/${resident.id}/mark`, session.cookies, {
      _csrf: session.csrfToken,
      state: states[index]!,
      version: '0'
    })));

  const rows = await pool.query<{ state: string; version: number; marked_by: string }>(
    'SELECT state, version, marked_by FROM attendance_marks WHERE resident_id = $1',
    [resident.id]
  );
  assert.equal(rows.rows.length, 1);
  const saved = rows.rows[0]!;
  assert.equal(saved.version, 1);
  assert.ok(sessions.some(({ educator }) => educator.id === saved.marked_by));

  const roomLocation = `/check/${DATE}/rooms/${room.id}#resident-${resident.id}`;
  for (const [index, response] of responses.entries()) {
    if (states[index] === saved.state) {
      assert.equal(response.statusCode, 303, `response ${index}`);
      assert.equal(response.headers.location, roomLocation);
    } else {
      assert.equal(response.statusCode, 409, `response ${index}`);
      assert.match(response.body, /Bereits von educator\.\d{2} um 20:00 als (an|ab)wesend erfasst\./);
    }
  }

  const audit = await pool.query("SELECT 1 FROM audit_log WHERE action = 'attendance.corrected'");
  assert.equal(audit.rowCount, 0);
});
