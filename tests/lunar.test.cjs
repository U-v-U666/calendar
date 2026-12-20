const { test } = require('node:test');
const assert = require('node:assert/strict');
const { getLunar, getSolar, getMonths, getTerm, getLabels, SUPPORTED_YEARS } = require('../app/lunar.js');

const texts = date => getLabels(date).map(item => item.text);

test('lunar conversion handles new year, year end and common months', () => {
  const newYear = getLunar('2026-02-17');
  assert.equal(newYear.year, 2026);
  assert.equal(newYear.month, 1);
  assert.equal(newYear.day, 1);
  assert.equal(newYear.isLeapMonth, false);
  assert.equal(newYear.monthName, '正月');
  assert.equal(newYear.isYearEnd, false);
  assert.equal(getLunar('2026-02-16').isYearEnd, true);
  assert.equal(getLunar('2026-12-19').monthName, '冬月');
  assert.equal(getLunar('2026-12-19').dayName, '十一');
  assert.equal(getLunar('2026-01-18').dayName, '三十');
  assert.equal(getLunar('2026-06-06').dayName, '廿一');
  assert.equal(getLunar('2024-08-23').dayName, '二十');
});

test('lunar dates outside 1900–2100 are not labelled', () => {
  assert.deepEqual(SUPPORTED_YEARS, [1900, 2100]);
  assert.equal(getLunar('1899-12-31'), null);
  assert.equal(getLunar('2101-01-01'), null);
  assert.deepEqual(getLabels('1899-12-31'), []);
  assert.deepEqual(getLabels('2101-01-01'), []);
  assert.equal(getLunar('1900-01-01').monthName, '腊月');
  assert.equal(getLunar('2100-12-31').monthName, '腊月');
});

test('lunar input converts ordinary months, leap months and supported boundary dates', () => {
  assert.equal(getSolar({ year: 2026, month: 1, day: 1 }), '2026-02-17');
  assert.equal(getSolar({ year: 2025, month: 6, day: 1, isLeapMonth: true }), '2025-07-25');
  assert.equal(getSolar({ year: 2026, month: 6, day: 1, isLeapMonth: true }), null);
  assert.equal(getSolar({ year: 2026, month: 1, day: 31 }), null);
  assert.equal(getSolar({ year: 1899, month: 1, day: 1 }), null);
  assert.equal(getLunar('2026-02-30'), null);
  assert.equal(getMonths(2025).filter(month => month.month === 6).length, 2);
  for (const date of ['1900-01-01', '2025-07-25', '2026-02-17', '2100-12-31']) {
    assert.equal(getSolar(getLunar(date)), date);
  }
});

test('the first day of a lunar month shows the month name instead of 初一', () => {
  assert.deepEqual(getLabels('2026-01-19'), [{ text: '腊月', kind: 'lunar' }]);
  assert.deepEqual(getLabels('2026-12-09'), [{ text: '冬月', kind: 'lunar' }]);
  assert.equal(getLunar('2026-12-09').dayName, '初一');
  // 2025 年闰六月，初一显示闰月月名。
  assert.deepEqual(getLabels('2025-07-25'), [{ text: '闰六月', kind: 'lunar' }]);
  assert.deepEqual(getLabels('2023-03-22'), [{ text: '闰二月', kind: 'lunar' }]);
});

test('traditional festivals replace the lunar day, including 除夕 on the last day', () => {
  assert.deepEqual(getLabels('2026-02-17'), [{ text: '春节', kind: 'lunar-festival' }]);
  assert.deepEqual(getLabels('2026-02-16'), [{ text: '除夕', kind: 'lunar-festival' }]);
  assert.deepEqual(getLabels('2026-02-10'), [{ text: '小年', kind: 'lunar-festival' }]);
  assert.deepEqual(getLabels('2026-01-26'), [{ text: '腊八', kind: 'lunar-festival' }]);
  assert.deepEqual(getLabels('2026-03-03'), [{ text: '元宵', kind: 'lunar-festival' }]);
  assert.deepEqual(getLabels('2026-06-19'), [{ text: '端午', kind: 'lunar-festival' }]);
  assert.deepEqual(getLabels('2026-09-25'), [{ text: '中秋', kind: 'lunar-festival' }]);
  // 闰月不重复过节（2025-08-02 为闰六月初九）。
  assert.deepEqual(getLabels('2025-08-02'), [{ text: '初九', kind: 'lunar' }]);
});

test('solar terms and solar festivals are detected on the correct days', () => {
  assert.deepEqual(getLabels('2026-12-22'), [{ text: '冬至', kind: 'term' }]);
  assert.deepEqual(getLabels('2026-04-05'), [{ text: '清明', kind: 'term' }]);
  assert.deepEqual(getLabels('2024-08-22'), [{ text: '处暑', kind: 'term' }]);
  assert.equal(getTerm('2024-08-23'), null);
  assert.deepEqual(getLabels('2026-06-05'), [{ text: '芒种', kind: 'term' }]);
  assert.deepEqual(getLabels('2026-10-01'), [{ text: '国庆节', kind: 'solar-festival' }]);
  assert.deepEqual(getLabels('2026-01-01'), [{ text: '元旦', kind: 'solar-festival' }]);
  // 节气覆盖初一（2025-08-23 为七月初一，也是处暑）。
  assert.deepEqual(getLabels('2025-08-23'), [{ text: '处暑', kind: 'term' }]);
});

test('overlapping festivals return every name in priority order', () => {
  assert.deepEqual(getLabels('2026-03-20'), [
    { text: '龙抬头', kind: 'lunar-festival' },
    { text: '春分', kind: 'term' },
  ]);
  assert.deepEqual(getLabels('2020-10-01'), [
    { text: '中秋', kind: 'lunar-festival' },
    { text: '国庆节', kind: 'solar-festival' },
  ]);
  assert.deepEqual(getLabels('2033-02-14'), [
    { text: '元宵', kind: 'lunar-festival' },
    { text: '情人节', kind: 'solar-festival' },
  ]);
});
