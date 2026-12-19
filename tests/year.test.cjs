const { test } = require('node:test');
const assert = require('node:assert/strict');
const { yearMonths, dayCoverage, coverageShade, shiftYear, COVERAGE_TOTAL_MINUTES } = require('../app/calendar.js');

const at = (id, startTime, endTime, extra = {}) => ({ id, allDay: false, startTime, endTime, ...extra });

test('year coverage is 16 hours and caps the ratio at 100%', () => {
  assert.equal(COVERAGE_TOTAL_MINUTES, 960);
  assert.deepEqual(dayCoverage([at('sixteen', '06:00', '22:00')]), { minutes: 960, ratio: 1 });
  assert.deepEqual(dayCoverage([at('long', '05:00', '22:00')]), { minutes: 1020, ratio: 1 });
  assert.deepEqual(dayCoverage([at('whole-day', '00:00', '23:59')]), { minutes: 1439, ratio: 1 });
});

test('year months are grouped by calendar month with Monday-first weeks and padded cells', () => {
  const months = yearMonths(2026);
  assert.equal(months.length, 12);
  assert.deepEqual(months.map(month => month.month), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  assert.deepEqual(months.map(month => month.key), ['2026-01', '2026-02', '2026-03', '2026-04', '2026-05', '2026-06', '2026-07', '2026-08', '2026-09', '2026-10', '2026-11', '2026-12']);
  // 2026-02-01 is a Sunday: six leading blanks put it in the last column of the first row.
  const february = months[1];
  assert.deepEqual(february.cells.slice(0, 6), [null, null, null, null, null, null]);
  assert.deepEqual(february.cells[6], { date: '2026-02-01', day: 1 });
  assert.equal(february.cells.length % 7, 0);
  for (const month of months) {
    assert.equal(month.cells.length % 7, 0);
    assert.equal(month.cells.filter(Boolean)[0].day, 1);
  }
  const all = months.flatMap(month => month.cells.filter(Boolean));
  assert.equal(all.length, 365);
  assert.equal(new Set(all.map(cell => cell.date)).size, 365);
  assert.equal(all.at(-1).date, '2026-12-31');
});

test('leap year February has 29 days and year navigation clamps leap days', () => {
  const leap = yearMonths(2024);
  assert.equal(leap.flatMap(month => month.cells.filter(Boolean)).length, 366);
  const february = leap[1].cells.filter(Boolean);
  assert.equal(february.length, 29);
  assert.equal(february.at(-1).date, '2024-02-29');
  assert.equal(shiftYear('2024-02-29', 1), '2025-02-28');
  assert.equal(shiftYear('2025-02-28', -1), '2024-02-28');
  assert.equal(shiftYear('2026-12-18', -1), '2025-12-18');
  assert.equal(shiftYear('2026-12-18', 1), '2027-12-18');
  assert.equal(shiftYear('1900-01-01', -1), null);
  assert.equal(shiftYear('9999-12-31', 1), null);
});

test('daily coverage sums the whole-day union of timed events', () => {
  assert.deepEqual(dayCoverage([]), { minutes: 0, ratio: 0 });
  assert.deepEqual(dayCoverage([at('one', '09:00', '11:00')]), { minutes: 120, ratio: 0.125 });

  // Overlapping events only count once; adjacent ones count both.
  assert.deepEqual(dayCoverage([
    at('a', '09:00', '11:00'),
    at('b', '10:00', '12:00'),
    at('c', '10:30', '11:30'),
  ]), { minutes: 180, ratio: 180 / 960 });
  assert.equal(dayCoverage([at('a', '09:00', '10:00'), at('b', '10:00', '11:00')]).minutes, 120);
  assert.equal(dayCoverage([at('outer', '08:00', '18:00'), at('inner', '09:00', '10:00')]).minutes, 600);
  assert.equal(dayCoverage([at('a', '09:00', '12:00'), at('b', '12:00', '14:00'), at('c', '13:00', '15:00')]).minutes, 360);
});

test('daily coverage includes early and late events, ignores all-day or invalid entries', () => {
  assert.deepEqual(dayCoverage([at('early', '04:00', '08:00')]), { minutes: 240, ratio: 0.25 });
  assert.deepEqual(dayCoverage([at('late', '21:00', '23:30')]), { minutes: 150, ratio: 150 / 960 });
  assert.deepEqual(dayCoverage([at('night', '22:30', '23:30')]), { minutes: 60, ratio: 60 / 960 });
  assert.deepEqual(dayCoverage([at('dawn', '00:00', '05:59')]), { minutes: 359, ratio: 359 / 960 });
  assert.deepEqual(dayCoverage([
    { id: 'all-day', allDay: true, startTime: null, endTime: null },
    at('bad', '12:00', '11:00'),
    at('garbage', '25:00', '26:00'),
    at('empty', null, null),
  ]), { minutes: 0, ratio: 0 });

  // Overlaps across the old 06:00–22:00 window boundary still dedupe before capping at 16 hours.
  assert.deepEqual(dayCoverage([at('a', '05:00', '10:00'), at('b', '09:00', '23:00')]), { minutes: 1080, ratio: 1 });
  assert.deepEqual(dayCoverage([at('a', '23:00', '23:30'), at('b', '22:30', '23:15')]), { minutes: 60, ratio: 60 / 960 });
});

test('coverage shade maps higher ratios to strictly darker colors with readable ink', () => {
  const lum = rgb => {
    const channel = value => { const v = value / 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
    return 0.2126 * channel(rgb[0]) + 0.7152 * channel(rgb[1]) + 0.0722 * channel(rgb[2]);
  };
  const ratios = [0, 0.05, 0.25, 0.5, 0.75, 1];
  const shades = ratios.map(coverageShade);
  assert.deepEqual(shades.map(shade => shade.ratio), ratios);
  assert.deepEqual(shades.map(shade => shade.mix), [0, 5, 25, 50, 75, 100]);
  for (let index = 1; index < shades.length; index++) {
    assert.ok(lum(shades[index].rgb) < lum(shades[index - 1].rgb), `ratio ${ratios[index]} should be darker`);
    for (let channel = 0; channel < 3; channel++) assert.ok(shades[index].rgb[channel] <= shades[index - 1].rgb[channel]);
  }
  assert.equal(shades[0].hex, '#ffffff');
  assert.equal(shades.at(-1).hex, '#1e6249');
  assert.equal(shades[0].inverse, false);
  assert.equal(shades.at(-1).inverse, true);
  assert.equal(coverageShade(-1).ratio, 0);
  assert.equal(coverageShade(2).ratio, 1);
  assert.equal(coverageShade(Number.NaN).ratio, 0);
});

test('coverage shade blends toward a theme endpoint when provided', () => {
  const blue = [39, 116, 87];
  assert.equal(coverageShade(0, blue).hex, '#ffffff');
  assert.equal(coverageShade(1, blue).hex, '#277457');
  assert.deepEqual(coverageShade(0.5, blue).rgb, [147, 186, 171]);
  assert.equal(coverageShade(1, blue).inverse, true);
  assert.equal(coverageShade(1, [300, -5, 87.4]).hex, '#ff0057');
  // 非数组或长度不对的端点回退到默认深绿，兼容 map 等传入索引参数的调用。
  assert.equal(coverageShade(1, 2).hex, '#1e6249');
  assert.equal(coverageShade(1, [1, 2]).hex, '#1e6249');
  assert.equal(coverageShade(1, null).hex, '#1e6249');
});

test('coverage shade supports a dark base and contrast ink', () => {
  const dark = { from: [27, 33, 35], to: [68, 166, 121], text: [228, 234, 232], inverse: [0, 0, 0] };
  assert.equal(coverageShade(0, dark).hex, '#1b2123');
  assert.equal(coverageShade(1, dark).hex, '#44a679');
  assert.equal(coverageShade(1, dark).inverse, true);
  assert.equal(coverageShade(0, dark).inverse, false);
  assert.equal(coverageShade(2, dark).hex, '#44a679');
  assert.equal(coverageShade(-1, dark).hex, '#1b2123');
});
