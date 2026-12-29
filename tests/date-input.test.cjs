const { test } = require('node:test');
const assert = require('node:assert/strict');
const { parseDateInput } = require('../app/date-input.js');

const parse = (text, today = '2026-12-19') => parseDateInput(text, { today });

test('desktop full dates accept existing formats, dots, full-width characters and separator spaces', () => {
  for (const text of [
    '2026-12-19', '2026/12/19', '20261219', '2026年12月19日',
    '2026.12.19', ' ２０２６／１２／１９　', '2026 / 12 / 19',
    '2026 年 12 月 19 号', '2026－12－19', '2026–12–19',
  ]) assert.deepEqual(parse(text), { date: '2026-12-19', error: '' }, text);
  for (const text of ['2026-1-9', '2026/1/9', '2026.1.9', '2026 年 1 月 9 日']) {
    assert.equal(parse(text).date, '2026-01-09', text);
  }
  assert.equal(parse(' \t　').date, '');
});

test('omitted years use the supplied system year even for a date already in the past', () => {
  for (const text of ['1/9', '1-9', '1.9', '1月9日', '1 月 9 号', '0109']) {
    assert.equal(parse(text).date, '2026-01-09', text);
    assert.equal(parse(text, '2027-01-01').date, '2027-01-09', text);
  }
  assert.equal(parse('2/29', '2024-12-31').date, '2024-02-29');
  assert.equal(parse('2/29').date, null);
});

test('relative dates cross months, leap days and years by calendar days', () => {
  for (const [text, expected] of Object.entries({
    今天: '2026-12-19', 今日: '2026-12-19', 明天: '2026-12-20', 后天: '2026-12-21',
    昨天: '2026-12-18', 前天: '2026-12-17', '3天后': '2026-12-22', '7 天 前': '2026-12-12',
    '０天后': '2026-12-19',
  })) assert.equal(parse(text).date, expected, text);
  assert.equal(parse('明天', '2026-12-31').date, '2027-01-01');
  assert.equal(parse('昨天', '2024-03-01').date, '2024-02-29');
  assert.equal(parse('后天', '2026-02-28').date, '2026-03-02');
  assert.equal(parse('2天后', '2026-03-07').date, '2026-03-09');
  assert.equal(parse('2天后', '2026-10-31').date, '2026-11-02');
});

test('week expressions use Monday-based calendar weeks and explicit week offsets', () => {
  for (const [text, expected] of Object.entries({
    本周三: '2026-12-16', 这周三: '2026-12-16', 周三: '2026-12-16',
    星期三: '2026-12-16', 礼拜三: '2026-12-16',
    下周一: '2026-12-21', 下星期天: '2026-12-27', 下礼拜日: '2026-12-27',
    下下周五: '2027-01-01', '本周7': '2026-12-20',
  })) assert.equal(parse(text).date, expected, text);
  assert.equal(parse('本周一', '2027-01-03').date, '2026-12-28');
  assert.equal(parse('下周一', '2027-01-03').date, '2027-01-04');
  assert.equal(parse('本周日', '2027-01-04').date, '2027-01-10');
});

test('invalid and ambiguous input is rejected without Date rollover or text extraction', () => {
  for (const text of [
    '2026-02-30', '2026-02-29', '1900-02-29', '2026-04-31', '2026-00-01', '2026-13-01',
    '2026-01-00', '2026-01-32', '2026129', '261219', '123', '19', '2026/12-19',
    '20 26/12/19', '提醒2026-12-19', '2026-12-19 12:00', '农历2026年正月初一',
    '明天开会', '下周八', '3.5天后', '-3天后', null,
  ]) {
    const result = parse(text);
    assert.equal(result.date, null, String(text));
    assert.ok(result.error, String(text));
  }
  assert.match(parse('2026-02-30').error, /2 月没有 30 日/);
  for (const text of ['26/12/19', '26-12-19', '26.12.19', '26年12月19日']) {
    assert.match(parse(text).error, /四位年份/, text);
  }
  assert.equal(parse('2000-02-29').date, '2000-02-29');
});

test('absolute and relative results remain within the desktop date range', () => {
  assert.equal(parse('1900-01-01').date, '1900-01-01');
  assert.equal(parse('9999-12-31').date, '9999-12-31');
  for (const [text, base] of [
    ['1899-12-31', '2026-12-19'], ['昨天', '1900-01-01'], ['明天', '9999-12-31'],
    ['下周一', '9999-12-31'], ['999999999999999999999天后', '2026-12-19'],
  ]) {
    assert.equal(parse(text, base).date, null, text);
    assert.match(parse(text, base).error, /1900–9999/, text);
  }
  assert.equal(parse('明天', '2026-02-30').date, null);
});
