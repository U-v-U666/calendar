const { test } = require('node:test');
const assert = require('node:assert/strict');
const { isRestDay, isWorkday, SUPPORTED_YEARS } = require('../app/holidays.js');

test('official holiday spans and makeup workdays are applied', () => {
  assert.deepEqual(SUPPORTED_YEARS, [2002, 2027]);
  // 2026：元旦 1/1–1/3 放假、1/4（周日）上班；春节 2/15–2/23 放假、2/14 与 2/28（周六）上班。
  assert.equal(isRestDay('2026-01-01'), true);
  assert.equal(isRestDay('2026-01-02'), true);
  assert.equal(isRestDay('2026-01-04'), false);
  assert.equal(isRestDay('2026-02-14'), false);
  assert.equal(isRestDay('2026-02-15'), true);
  assert.equal(isRestDay('2026-02-16'), true);
  assert.equal(isRestDay('2026-02-23'), true);
  assert.equal(isRestDay('2026-02-28'), false);
  assert.equal(isRestDay('2026-04-06'), true);
  assert.equal(isRestDay('2026-05-09'), false);
  assert.equal(isRestDay('2026-10-01'), true);
  assert.equal(isRestDay('2026-10-07'), true);
  assert.equal(isRestDay('2026-10-10'), false);
  assert.equal(isRestDay('2026-10-11'), true);
  // 2027：端午 6/9、中秋 9/15 各放假一天；1/31、2/14（周日）与 9/26（周日）、10/9（周六）上班。
  assert.equal(isRestDay('2027-01-31'), false);
  assert.equal(isRestDay('2027-02-05'), true);
  assert.equal(isRestDay('2027-02-13'), true);
  assert.equal(isRestDay('2027-02-14'), false);
  assert.equal(isRestDay('2027-05-08'), false);
  assert.equal(isRestDay('2027-06-09'), true);
  assert.equal(isRestDay('2027-09-15'), true);
  assert.equal(isRestDay('2027-09-26'), false);
  assert.equal(isRestDay('2027-10-09'), false);
  // 2025：国庆中秋 10/1–10/8 放假，9/28（周日）与 10/11（周六）上班。
  assert.equal(isRestDay('2025-01-28'), true);
  assert.equal(isRestDay('2025-09-28'), false);
  assert.equal(isRestDay('2025-10-08'), true);
  assert.equal(isRestDay('2025-10-11'), false);
  assert.equal(isWorkday('2025-09-28'), true);
});

test('ordinary weekends stay rest days and weekdays stay workdays', () => {
  assert.equal(isRestDay('2026-12-18'), false);
  assert.equal(isRestDay('2026-12-19'), true);
  assert.equal(isRestDay('2026-12-20'), true);
  assert.equal(isRestDay('2026-12-21'), false);
  assert.equal(isWorkday('2026-12-18'), true);
});

test('years without official schedule fall back to weekends only', () => {
  assert.equal(isRestDay('2001-01-01'), false);
  assert.equal(isRestDay('2001-01-06'), true);
  assert.equal(isRestDay('2028-01-01'), true);
  assert.equal(isRestDay('2028-01-03'), false);
  assert.equal(isRestDay('1900-01-06'), true);
  assert.equal(isRestDay('not-a-date'), false);
});
