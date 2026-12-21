import assert from 'node:assert/strict';
import test from 'node:test';
import { MAX_RANGE_DAYS, validateRange } from '../../src/absences/repository.ts';
import { parseCheckDate } from '../../src/check/check-day.ts';

void test('parseCheckDate accepts only real calendar dates in YYYY-MM-DD', () => {
  assert.equal(parseCheckDate('2028-02-29'), '2028-02-29');
  assert.equal(parseCheckDate('2027-02-28'), '2027-02-28');
  assert.equal(parseCheckDate('2027-12-31'), '2027-12-31');
  assert.equal(parseCheckDate('2000-02-29'), '2000-02-29');
  for (const value of [
    '2027-02-29', '2027-02-30', '2100-02-29', '2027-04-31', '2027-13-01', '2027-00-10',
    '2027-01-00', '2027-01-32', '0000-01-01', '2027-1-15', '15.01.2027', '2027-01-15T00:00',
    ' 2027-01-15', '', 'abcd-ef-gh'
  ]) {
    assert.equal(parseCheckDate(value), null, value);
  }
});

void test('validateRange reports each problem at its exact limit', () => {
  const open = '2027-01-14';
  assert.equal(MAX_RANGE_DAYS, 31);
  assert.equal(validateRange('2027-01-14', '2027-01-14', open), null);
  assert.equal(validateRange('2027-01-13', '2027-01-14', open), 'in_past');
  assert.equal(validateRange('2027-01-17', '2027-01-16', open), 'reversed');
  assert.equal(validateRange('2027-01-17', '2027-01-15', open), 'reversed');
  // 14 Jan to 13 Feb is 31 dates; 14 Jan to 14 Feb is 32.
  assert.equal(validateRange('2027-01-14', '2027-02-13', open), null);
  assert.equal(validateRange('2027-01-14', '2027-02-14', open), 'too_long');
  // Across a month end and a leap day.
  assert.equal(validateRange('2028-02-15', '2028-03-16', '2028-02-01'), null);
  assert.equal(validateRange('2028-02-15', '2028-03-17', '2028-02-01'), 'too_long');
  // A past start is reported before the other problems.
  assert.equal(validateRange('2027-01-01', '2026-12-01', open), 'in_past');
});
