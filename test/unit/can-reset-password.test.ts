import assert from 'node:assert/strict';
import test from 'node:test';
import { canResetPassword } from '../../src/accounts/routes.ts';
import type { Role } from '../../src/accounts/repository.ts';

const ACTOR_ID = '00000000-0000-4000-8000-000000000001';
const TARGET_ID = '00000000-0000-4000-8000-000000000002';

const expected: Record<Role, Record<Role, boolean>> = {
  administrator: { administrator: true, educator: true, resident: true },
  educator: { administrator: false, educator: false, resident: false },
  resident: { administrator: false, educator: false, resident: false }
};

void test('canResetPassword for every pair of actor and target role', () => {
  for (const actor of Object.keys(expected) as Role[]) {
    for (const target of Object.keys(expected[actor]) as Role[]) {
      assert.equal(
        canResetPassword(actor, ACTOR_ID, { id: TARGET_ID, role: target }),
        expected[actor][target],
        `${actor} -> ${target}`
      );
    }
  }
});

void test('canResetPassword refuses the own account for every role', () => {
  for (const role of Object.keys(expected) as Role[]) {
    assert.equal(canResetPassword(role, ACTOR_ID, { id: ACTOR_ID, role }), false, role);
  }
});
