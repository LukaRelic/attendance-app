import assert from 'node:assert/strict';
import test from 'node:test';
import { reportStateLabel } from '../../src/presence/labels.ts';
import { REPORT_STATES } from '../../src/presence/repository.ts';

void test('report states have their own labels, distinct from mark states', () => {
  assert.equal(reportStateLabel('left'), 'außer Haus');
  assert.equal(reportStateLabel('returned'), 'zurück im Haus');
  assert.deepEqual(REPORT_STATES, ['left', 'returned']);
});
