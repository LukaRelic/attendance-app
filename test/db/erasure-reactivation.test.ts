import assert from 'node:assert/strict';
import test from 'node:test';
import type { Pool } from 'pg';
import { reactivateAccount } from '../../src/accounts/administration.ts';
import { erasePerson } from '../../src/erasure/erase.ts';
import { createTestDatabase } from '../helpers/db.ts';
import { insertResident, insertRoom, insertUser } from '../helpers/retention.ts';

const REFUSAL = { method: 'POST', route: '/accounts/:id/reactivate' };
const DEACTIVATED_AT = '2027-01-10T12:00:00Z';

async function accountState(pool: Pool, id: string) {
  const result = await pool.query<{ deactivated_at: Date | null; erased_at: Date | null }>(
    'SELECT deactivated_at, erased_at FROM users WHERE id = $1',
    [id]
  );
  return result.rows[0] ?? null;
}

void test('a reactivation and an erasure of the same account at the same moment never both succeed', async (t) => {
  const database = await createTestDatabase();
  t.after(database.close);
  const { pool } = database;

  const anna = await insertUser(pool, { username: 'anna.verwaltung', role: 'administrator' });
  const bert = await insertUser(pool, { username: 'bert.verwaltung', role: 'administrator' });
  const room = await insertRoom(pool, 'Ahorn', 1);

  await t.test('an erasure that ran first makes the reactivation answer not_found', async () => {
    const target = await insertUser(pool, { username: 'dora.betreuerin', role: 'educator', deactivatedAt: DEACTIVATED_AT });
    assert.equal(await erasePerson(pool, { targetId: target, actorId: bert, confirmUsername: 'dora.betreuerin' }), 'erased');
    const reactivation = await reactivateAccount(pool, { actorId: anna, targetId: target, refusal: REFUSAL });
    assert.equal(reactivation.kind, 'not_found');
    const state = await accountState(pool, target);
    assert.ok(state?.erased_at);
    assert.ok(state.deactivated_at, 'the placeholder stays deactivated');
  });

  for (let round = 0; round < 12; round += 1) {
    const resident = round % 3 === 2;
    const username = `ziel.${String(round).padStart(2, '0')}`;
    const target = resident
      ? (await insertResident(pool, {
        username, firstName: 'Lina', familyName: 'Beispiel', roomId: room, deactivatedAt: DEACTIVATED_AT
      })).userId
      : await insertUser(pool, { username, role: 'educator', deactivatedAt: DEACTIVATED_AT });

    // Alternate which call starts first, so both orders get a chance to win.
    const reactivate = () => reactivateAccount(pool, { actorId: anna, targetId: target, refusal: REFUSAL });
    const erase = () => erasePerson(pool, { targetId: target, actorId: bert, confirmUsername: username });
    const [reactivation, erasure] = round % 2 === 0
      ? await Promise.all([reactivate(), erase()])
      : await Promise.all([erase(), reactivate()]).then(([e, r]) => [r, e] as const);

    const state = await accountState(pool, target);
    if (erasure === 'erased') {
      assert.equal(reactivation.kind, 'not_found', `round ${round}`);
      if (resident) {
        assert.equal(state, null, `round ${round}: the resident is gone`);
      } else {
        assert.ok(state?.erased_at, `round ${round}: erased`);
        assert.ok(state.deactivated_at, `round ${round}: an erased account is never active`);
      }
    } else {
      assert.equal(erasure, 'active', `round ${round}`);
      assert.equal(reactivation.kind, 'changed', `round ${round}`);
      assert.ok(state, `round ${round}: the account still exists`);
      assert.equal(state.erased_at, null, `round ${round}: not erased`);
      assert.equal(state.deactivated_at, null, `round ${round}: active`);
    }
  }
});
