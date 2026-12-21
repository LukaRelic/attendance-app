import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { createTestDatabase } from '../helpers/db.ts';
import { insertResident, insertRoom, insertUser, setPeriod, snapshotAll } from '../helpers/retention.ts';

const commandPath = fileURLToPath(new URL('../../src/cli/retention.ts', import.meta.url));

function run(databaseUrl: string, args: string[] = [], extraEnv: Record<string, string> = {}) {
  const env = { ...process.env };
  delete env.RETENTION_ALLOW_PLACEHOLDER;
  delete env.RETENTION_DATABASE_URL;
  return spawnSync(process.execPath, [commandPath, ...args], {
    encoding: 'utf8',
    env: { ...env, RETENTION_DATABASE_URL: databaseUrl, ...extraEnv }
  });
}

void test('retention CLI dry run prints one safe line per kind', async (context) => {
  const database = await createTestDatabase();
  context.after(database.close);
  for (const kind of [
    'marks', 'corrections', 'reports', 'excuses', 'deactivated_residents',
    'deactivated_staff', 'login_traces', 'audit'
  ]) await setPeriod(database, kind, 30, 'placeholder');

  const result = run(database.retentionConnectionString, ['--dry-run'], { RETENTION_ALLOW_PLACEHOLDER: 'true' });
  assert.equal(result.status, 0, result.stderr);
  const lines = result.stdout.trim().split('\n');
  assert.equal(lines.length, 9);
  assert.deepEqual(lines.slice(0, 8).map((line) => line.split(':')[0]), [
    'marks', 'corrections', 'reports', 'excuses', 'deactivated_residents',
    'deactivated_staff', 'login_traces', 'audit'
  ]);
  assert.match(lines[0]!, /0 Einträge würden gelöscht/);
  assert.match(lines[8]!, /Testlauf/);
  assert.equal(`${result.stdout}${result.stderr}`.includes(database.retentionConnectionString), false);
});

void test('retention CLI rejects unknown arguments and invalid placeholder configuration', async (context) => {
  const database = await createTestDatabase();
  context.after(database.close);

  const unknown = run(database.retentionConnectionString, ['--unknown'], { RETENTION_ALLOW_PLACEHOLDER: 'true' });
  assert.equal(unknown.status, 1);
  assert.match(unknown.stderr, /Verwendung/);

  const invalid = run(database.retentionConnectionString, [], { RETENTION_ALLOW_PLACEHOLDER: 'yes' });
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /RETENTION_ALLOW_PLACEHOLDER/);
  assert.equal(invalid.stdout, '');
});

void test('retention CLI refuses placeholders without opt-in and does not print names or URLs', async (context) => {
  const database = await createTestDatabase();
  context.after(database.close);
  for (const kind of [
    'marks', 'corrections', 'reports', 'excuses', 'deactivated_residents',
    'deactivated_staff', 'login_traces', 'audit'
  ]) await setPeriod(database, kind, 30, 'placeholder');
  const roomId = await insertRoom(database.superPool, 'Birke', 1);
  const educatorId = await insertUser(database.superPool, { username: 'erik.betreuer', role: 'educator' });
  const resident = await insertResident(database.superPool, {
    username: 'lina.beispiel', firstName: 'Lina', familyName: 'Beispiel', roomId
  });
  await database.superPool.query(
    `INSERT INTO attendance_marks (check_date, resident_id, state, version, marked_by, marked_at)
     VALUES ('2000-01-01', $1, 'present', 1, $2, now())`,
    [resident.residentId, educatorId]
  );
  const before = await snapshotAll(database);
  const result = run(database.retentionConnectionString);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Platzhalter/);
  assert.match(result.stderr, /Es wurde nichts gelöscht/);
  assert.equal(result.stdout, '');
  assert.equal(`${result.stdout}${result.stderr}`.includes('lina.beispiel'), false);
  assert.equal(`${result.stdout}${result.stderr}`.includes(database.retentionConnectionString), false);
  assert.deepEqual(await snapshotAll(database), before);
});

void test('retention CLI that stops part-way lists what it already deleted', async (context) => {
  const database = await createTestDatabase();
  context.after(database.close);
  for (const kind of ['marks', 'corrections', 'reports']) await setPeriod(database, kind, 30, 'approved');
  await setPeriod(database, 'excuses', 0, 'approved');
  const roomId = await insertRoom(database.superPool, 'Birke', 1);
  const educatorId = await insertUser(database.superPool, { username: 'erik.betreuer', role: 'educator' });
  const resident = await insertResident(database.superPool, {
    username: 'lina.beispiel', firstName: 'Lina', familyName: 'Beispiel', roomId
  });
  await database.superPool.query(
    `INSERT INTO attendance_marks (check_date, resident_id, state, version, marked_by, marked_at)
     VALUES ('2000-01-01', $1, 'present', 1, $2, now())`,
    [resident.residentId, educatorId]
  );

  const dryRun = run(database.retentionConnectionString, ['--dry-run']);
  assert.equal(dryRun.status, 1);
  assert.match(dryRun.stdout, /^marks: .* 1 Einträge würden gelöscht\./);
  assert.doesNotMatch(dryRun.stderr, /bereits erfolgt/);

  const result = run(database.retentionConnectionString);
  assert.equal(result.status, 1);
  const lines = result.stdout.trim().split('\n');
  assert.deepEqual(lines.map((line) => line.split(':')[0]), ['marks', 'corrections', 'reports']);
  assert.match(lines[0]!, /1 Einträge gelöscht/);
  assert.match(result.stderr, /excuses fehlgeschlagen: Aufbewahrungsfrist ist ungültig/);
  assert.match(result.stderr, /oben genannten Löschungen sind bereits erfolgt/);
  assert.equal((await database.superPool.query('SELECT 1 FROM attendance_marks')).rowCount, 0);
});
