import assert from 'node:assert/strict';
import test from 'node:test';
import { checkWindow, formatWeekdayDate, viennaInstant } from '../../src/check/check-day.ts';

void test('viennaInstant maps 00:00 and 06:00 Vienna time to UTC in winter, summer and on DST nights', () => {
  const cases: { date: string; hour: number; utc: string }[] = [
    // Winter, CET (+01:00)
    { date: '2027-01-11', hour: 0, utc: '2027-01-10T23:00:00.000Z' },
    { date: '2027-01-11', hour: 6, utc: '2027-01-11T05:00:00.000Z' },
    // Summer, CEST (+02:00)
    { date: '2027-07-15', hour: 0, utc: '2027-07-14T22:00:00.000Z' },
    { date: '2027-07-15', hour: 6, utc: '2027-07-15T04:00:00.000Z' },
    // Clocks go forward at 02:00 on 28 March 2027
    { date: '2027-03-28', hour: 0, utc: '2027-03-27T23:00:00.000Z' },
    { date: '2027-03-28', hour: 6, utc: '2027-03-28T04:00:00.000Z' },
    // Clocks go back at 03:00 on 31 October 2027
    { date: '2027-10-31', hour: 0, utc: '2027-10-30T22:00:00.000Z' },
    { date: '2027-10-31', hour: 6, utc: '2027-10-31T05:00:00.000Z' }
  ];
  for (const { date, hour, utc } of cases) {
    assert.equal(viennaInstant(date, hour).toISOString(), utc, `${date} ${hour}:00`);
  }
});

void test('checkWindow runs from 06:00 to 06:00 the next day in Vienna', () => {
  assert.deepEqual(checkWindow('2027-03-27'), {
    start: new Date('2027-03-27T05:00:00Z'),
    end: new Date('2027-03-28T04:00:00Z')
  });
  assert.deepEqual(checkWindow('2027-10-30'), {
    start: new Date('2027-10-30T04:00:00Z'),
    end: new Date('2027-10-31T05:00:00Z')
  });
  assert.deepEqual(checkWindow('2027-01-14'), {
    start: new Date('2027-01-14T05:00:00Z'),
    end: new Date('2027-01-15T05:00:00Z')
  });
});

void test('formatWeekdayDate gives the short weekday and date in Vienna', () => {
  assert.equal(formatWeekdayDate(new Date('2027-01-11T16:00:00Z')), 'Mo., 11.01.');
  // 23:30 UTC on Sunday is already Monday in Vienna.
  assert.equal(formatWeekdayDate(new Date('2027-01-10T23:30:00Z')), 'Mo., 11.01.');
  assert.equal(formatWeekdayDate(new Date('2027-07-15T10:00:00Z')), 'Do., 15.07.');
});
