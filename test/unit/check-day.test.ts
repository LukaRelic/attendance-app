import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CHECK_TIME_ZONE,
  addDays,
  formatTime,
  isCheckOpen,
  lastClosedCheckDate,
  openCheckDate,
  viennaDateTime
} from '../../src/check/check-day.ts';

void test('check dates use Vienna wall-clock time across night and daylight-saving boundaries', () => {
  const cases = [
    {
      date: '2027-01-14',
      accepted: '2027-01-15T04:59:59Z',
      refused: '2027-01-15T05:00:00Z'
    },
    {
      date: '2027-03-27',
      accepted: '2027-03-28T03:59:59Z',
      refused: '2027-03-28T04:00:00Z'
    },
    {
      date: '2027-10-30',
      accepted: '2027-10-31T04:59:59Z',
      refused: '2027-10-31T05:00:00Z'
    }
  ];

  for (const boundary of cases) {
    assert.equal(openCheckDate(new Date(boundary.accepted)), boundary.date);
    assert.equal(lastClosedCheckDate(new Date(boundary.accepted)), addDays(boundary.date, -1));
    assert.equal(openCheckDate(new Date(boundary.refused)), addDays(boundary.date, 1));
  }

  assert.equal(openCheckDate(new Date('2027-01-14T22:50:00Z')), '2027-01-14');
  assert.equal(openCheckDate(new Date('2027-01-14T23:10:00Z')), '2027-01-14');
  assert.equal(isCheckOpen('2027-01-14', new Date('2027-01-14T23:10:00Z')), true);
});

void test('the open check changes at 06:00 Vienna time', () => {
  assert.equal(openCheckDate(new Date('2027-01-15T04:59:00Z')), '2027-01-14');
  assert.equal(openCheckDate(new Date('2027-01-15T05:00:00Z')), '2027-01-15');
  assert.deepEqual(viennaDateTime(new Date('2027-01-15T04:59:00Z')), {
    date: '2027-01-15',
    hour: 5,
    minute: 59
  });
});

void test('calendar day addition crosses month and year ends', () => {
  assert.equal(addDays('2027-01-31', 1), '2027-02-01');
  assert.equal(addDays('2027-12-31', 1), '2028-01-01');
  assert.equal(addDays('2027-01-01', -1), '2026-12-31');
});

void test('time formatting and Intl use Europe/Vienna', () => {
  assert.equal(formatTime(new Date('2027-01-14T19:04:00Z')), '20:04');
  assert.equal(
    new Intl.DateTimeFormat('en', { timeZone: CHECK_TIME_ZONE }).resolvedOptions().timeZone,
    'Europe/Vienna'
  );
});
