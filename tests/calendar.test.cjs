const { test } = require('node:test');
const assert = require('node:assert/strict');
const { monthGrid, shiftMonth, shiftDay, startOfWeek, isoWeekNumber, categoryId, sortEvents, eventKind, daySlots, weekDays, layoutWeekEvents, DAY_SLOTS } = require('../app/calendar.js');

test('week badge follows Monday-based ISO week years', () => {
  assert.equal(isoWeekNumber('2026-12-18'), 51);
  assert.equal(isoWeekNumber('2027-01-03'), 53);
  assert.equal(isoWeekNumber('2027-01-04'), 1);
  assert.equal(isoWeekNumber('2024-12-30'), 1);
});

test('legacy entries use origin defaults until explicitly categorized', () => {
  assert.equal(categoryId({}), 'personal');
  assert.equal(categoryId({ origin: { kind: 'nju' } }), 'course');
  assert.equal(categoryId({ origin: { kind: 'nju' }, categoryId: 'sport' }), 'sport');
});

test('month grids start on Monday and include leap days and year transitions', () => {
  const leap = monthGrid(2024, 2);
  assert.equal(leap.length, 42);
  assert.equal(leap[0].date, '2024-01-29');
  assert.equal(leap.filter(day => day.inMonth).length, 29);
  const sunday = monthGrid(2026, 2);
  assert.equal(sunday[0].date, '2026-01-26');
  assert.equal(sunday[6].date, '2026-02-01');
  assert.equal(monthGrid(2026, 12).at(-1).date, '2027-01-10');
});

test('month navigation clamps month ends and handles supported year limits', () => {
  assert.equal(shiftMonth('2026-01-31', 1), '2026-02-28');
  assert.equal(shiftMonth('2024-03-31', -1), '2024-02-29');
  assert.equal(shiftMonth('2026-12-18', 1), '2027-01-18');
  assert.equal(shiftMonth('1900-01-01', -1), null);
  assert.equal(shiftMonth('9999-12-31', 1), null);
  assert.equal(monthGrid(9999, 12).at(-1).disabled, true);
});

test('day navigation crosses months and daylight-saving dates using civil dates', () => {
  assert.equal(shiftDay('2026-12-31', 1), '2027-01-01');
  assert.equal(shiftDay('2024-03-01', -1), '2024-02-29');
  assert.equal(shiftDay('2026-03-07', 2), '2026-03-09');
  assert.equal(shiftDay('1900-01-01', -1), null);
  assert.equal(shiftDay('9999-12-31', 1), null);
});

test('continuous weeks align to Monday across months, leap days, and date limits', () => {
  assert.equal(startOfWeek('2026-12-31'), '2026-12-28');
  assert.equal(startOfWeek('2027-01-01'), '2026-12-28');
  assert.equal(startOfWeek('2024-02-29'), '2024-02-26');
  assert.equal(startOfWeek('1900-01-01'), '1900-01-01');
  assert.equal(startOfWeek('9999-12-31'), '9999-12-27');
  assert.equal(shiftDay(startOfWeek('2026-12-31'), 7), '2027-01-04');
});

test('all-day events sort first followed by start time, without changing the source', () => {
  const events = [
    { id: 'late', allDay: false, startTime: '15:00', createdAt: '2026-12-18T01:00:00Z' },
    { id: 'early', allDay: false, startTime: '09:00', createdAt: '2026-12-18T02:00:00Z' },
    { id: 'all', allDay: true, startTime: null, createdAt: '2026-12-18T03:00:00Z' },
  ];
  assert.deepEqual(sortEvents(events).map(event => event.id), ['all', 'early', 'late']);
  assert.equal(events[0].id, 'late');
});

test('calendar previews prioritize important events while the agenda stays chronological', () => {
  const events = [
    { id: 'all', allDay: true, startTime: null, createdAt: '2026-12-18T01:00:00Z' },
    { id: 'normal', allDay: false, startTime: '09:00', important: false, createdAt: '2026-12-18T01:00:00Z' },
    { id: 'important-late', allDay: false, startTime: '17:00', important: true, createdAt: '2026-12-18T01:00:00Z' },
    { id: 'important-early', allDay: false, startTime: '14:00', important: true, createdAt: '2026-12-18T01:00:00Z' },
  ];
  assert.deepEqual(sortEvents(events, true).map(event => event.id), ['important-early', 'important-late', 'all', 'normal']);
  assert.deepEqual(sortEvents(events).map(event => event.id), ['all', 'normal', 'important-early', 'important-late']);
});

test('day slots cover 06:00–22:00 in two-hour blocks', () => {
  assert.equal(DAY_SLOTS.length, 8);
  assert.deepEqual(DAY_SLOTS[0], { start: 6, end: 8 });
  assert.deepEqual(DAY_SLOTS[3], { start: 12, end: 14 });
  assert.deepEqual(DAY_SLOTS.at(-1), { start: 20, end: 22 });
  const empty = daySlots([]);
  assert.equal(empty.length, 8);
  assert.ok(empty.every(slot => slot.events.length === 0 && slot.kind === ''));
});

test('events occupy every overlapped slot with half-open boundaries', () => {
  const at = (startTime, endTime) => ({ allDay: false, startTime, endTime, createdAt: '2026-12-18T00:00:00Z' });
  const occupied = events => daySlots(events).map((slot, index) => (slot.events.length ? index : -1)).filter(index => index >= 0);
  assert.deepEqual(occupied([at('10:00', '12:00')]), [2]);
  assert.deepEqual(occupied([at('09:00', '10:00')]), [1]);
  assert.deepEqual(occupied([at('09:30', '11:00')]), [1, 2]);
  assert.deepEqual(occupied([at('12:30', '14:30')]), [3, 4]);
  assert.deepEqual(occupied([at('19:00', '21:30')]), [6, 7]);
});

test('events outside 06:00–22:00 attach to the nearest edge slot', () => {
  const at = (startTime, endTime) => ({ allDay: false, startTime, endTime, createdAt: '2026-12-18T00:00:00Z' });
  const occupied = events => daySlots(events).map((slot, index) => (slot.events.length ? index : -1)).filter(index => index >= 0);
  assert.deepEqual(occupied([at('04:00', '05:30')]), [0]);
  assert.deepEqual(occupied([at('22:30', '23:30')]), [7]);
  assert.deepEqual(occupied([at('05:00', '07:00')]), [0]);
  assert.deepEqual(occupied([at('21:00', '23:00')]), [7]);
});

test('all-day events stay out of time slots and same-slot shapes follow priority', () => {
  const base = { allDay: false, createdAt: '2026-12-18T00:00:00Z' };
  const course = { ...base, title: '数据结构与算法', startTime: '14:00', endTime: '15:40', origin: { kind: 'nju' }, important: false };
  const personal = { ...base, title: '实验室值班', startTime: '14:30', endTime: '15:00', important: false };
  const important = { ...base, title: '项目答辩', startTime: '14:30', endTime: '15:30', important: true };
  const allDay = { ...base, title: '室友生日', allDay: true, startTime: null, endTime: null, important: false };
  assert.equal(eventKind(course), 'course');
  assert.equal(eventKind(personal), 'personal');
  assert.equal(eventKind(important), 'important');
  assert.equal(eventKind({ ...course, important: true }), 'important');
  const courseSlots = daySlots([personal, course, allDay]);
  assert.equal(courseSlots[4].kind, 'course');
  assert.equal(courseSlots[4].events.length, 2);
  assert.equal(courseSlots.filter(slot => slot.events.length).length, 1);
  assert.equal(daySlots([personal, important])[4].kind, 'important');
  assert.equal(daySlots([personal])[4].kind, 'personal');
});

test('same-slot preview breaks ties by overlap share, time order, then entry order', () => {
  const base = { allDay: false, important: false, createdAt: '2026-12-18T00:00:00Z' };
  const pick = (events, index = 4) => {
    const slot = daySlots(events)[index];
    return slot.event && slot.event.id;
  };

  // 重要日程即使只占该时段的一小部分也优先。
  const importantShort = { ...base, id: 'important-short', important: true, startTime: '15:30', endTime: '16:00' };
  const personalLong = { ...base, id: 'personal-long', startTime: '14:00', endTime: '16:00' };
  const importantSlots = daySlots([personalLong, importantShort]);
  assert.equal(importantSlots[4].kind, 'important');
  assert.equal(importantSlots[4].event.id, 'important-short');
  assert.equal(importantSlots[4].events.length, 2);

  // 重要程度相同，时段占用占比更高者优先，与录入顺序和开始时间先后无关。
  const shortEarly = { ...base, id: 'short-early', startTime: '14:00', endTime: '14:30' };
  const longLate = { ...base, id: 'long-late', startTime: '15:00', endTime: '16:00' };
  assert.equal(pick([shortEarly, longLate]), 'long-late');
  assert.equal(pick([longLate, shortEarly]), 'long-late');

  // 占比相同，按时间先后（开始时间，其次结束时间）。
  const early = { ...base, id: 'early', startTime: '14:00', endTime: '15:00' };
  const late = { ...base, id: 'late', startTime: '15:00', endTime: '16:00' };
  assert.equal(pick([late, early]), 'early');
  const longerSameStart = { ...base, id: 'longer-same-start', startTime: '15:00', endTime: '17:00' };
  const shorterSameStart = { ...base, id: 'shorter-same-start', startTime: '15:00', endTime: '16:00' };
  assert.equal(pick([longerSameStart, shorterSameStart]), 'shorter-same-start');

  // 开始、结束和占比都相同，按录入顺序（createdAt，其次数组顺序）。
  const firstEntered = { ...base, id: 'first-entered', startTime: '14:00', endTime: '15:00', createdAt: '2026-12-18T01:00:00Z' };
  const nextEntered = { ...base, id: 'next-entered', startTime: '14:00', endTime: '15:00', createdAt: '2026-12-18T02:00:00Z' };
  assert.equal(pick([nextEntered, firstEntered]), 'first-entered');
  const sameTimeA = { ...base, id: 'same-time-a', startTime: '14:00', endTime: '15:00' };
  const sameTimeB = { ...base, id: 'same-time-b', startTime: '14:00', endTime: '15:00' };
  assert.equal(pick([sameTimeA, sameTimeB]), 'same-time-a');
  const tieA = { ...base, title: '并列 A', startTime: '13:30', endTime: '14:30' };
  const tieB = { ...base, title: '并列 B', startTime: '13:30', endTime: '14:30' };
  assert.equal(daySlots([tieB, tieA])[4].kind, 'personal');
  assert.equal(daySlots([tieB, tieA])[4].event.title, '并列 B');
  assert.deepEqual(daySlots([]).map(slot => slot.event), Array(8).fill(null));
});

test('slot share reflects the displayed event occupancy inside the two-hour slot', () => {
  const at = (id, startTime, endTime, extra = {}) => ({ id, allDay: false, startTime, endTime, createdAt: '2026-12-18T00:00:00Z', ...extra });

  assert.deepEqual(daySlots([]).map(slot => slot.share), Array(8).fill(0));
  assert.equal(daySlots([at('full', '14:00', '16:00')])[4].share, 1);
  assert.equal(daySlots([at('half', '14:00', '15:00')])[4].share, 0.5);
  assert.equal(daySlots([at('quarter', '15:30', '16:00')])[4].share, 0.25);

  // 跨时段的日程在每个时段各按交集时长计算占比。
  const across = daySlots([at('across', '13:30', '15:00')]);
  assert.equal(across[3].share, 0.25);
  assert.equal(across[4].share, 0.5);
  assert.equal(across[5].share, 0);

  // 占比跟随该时段最终显示的那个日程。
  const personalLong = at('personal-long', '14:00', '16:00');
  const importantShort = at('important-short', '15:30', '16:00', { important: true });
  assert.equal(daySlots([personalLong, importantShort])[4].share, 0.25);
  const course = at('course', '14:30', '16:00', { origin: { kind: 'nju' } });
  assert.equal(daySlots([personalLong, course])[4].share, 0.75);

  // 显示范围外的日程挂到边缘时段，按自身时长占比（上限 1）。
  assert.equal(daySlots([at('early', '04:00', '05:30')])[0].share, 0.75);
  assert.equal(daySlots([at('clamped', '02:00', '05:30')])[0].share, 1);
  assert.equal(daySlots([at('partial', '21:00', '23:00')])[7].share, 0.5);
  assert.equal(daySlots([at('late', '22:30', '23:30')])[7].share, 0.5);
});

test('week dates run Monday to Sunday across years and stop at the supported date limit', () => {
  assert.deepEqual(weekDays('2026-12-31'), ['2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02', '2027-01-03']);
  assert.deepEqual(weekDays('9999-12-31'), ['9999-12-27', '9999-12-28', '9999-12-29', '9999-12-30', '9999-12-31', null, null]);
});

test('overlapping weekly events occupy separate columns while adjacent events share the full width', () => {
  const at = (id, startTime, endTime) => ({ id, allDay: false, startTime, endTime });
  const items = layoutWeekEvents([at('a', '09:00', '12:00'), at('b', '09:30', '10:30'), at('c', '10:00', '11:00'), at('d', '12:00', '13:00')]);
  assert.deepEqual(items.map(item => item.columns), [3, 3, 3, 1]);
  assert.deepEqual(items.map(item => item.column), [0, 1, 2, 0]);
  for (const a of items) for (const b of items) {
    if (a !== b && a.start < b.end && b.start < a.end) assert.notEqual(a.column, b.column);
  }
});

test('short weekly blocks remain clickable without overlapping or extending beyond midnight', () => {
  const source = [
    { id: 'first', startTime: '12:00', endTime: '12:05' },
    { id: 'second', startTime: '12:05', endTime: '12:10' },
    { id: 'late', startTime: '23:58', endTime: '23:59' },
  ];
  const before = JSON.stringify(source);
  const items = layoutWeekEvents(source, 22.5);
  assert.notEqual(items[0].column, items[1].column);
  assert.ok(items.every(item => item.displayEnd - item.displayStart >= 22.5 && item.displayStart >= 0 && item.displayEnd <= 1440));
  assert.equal(items.at(-1).start, 1438);
  assert.equal(JSON.stringify(source), before);
});

test('all-day or malformed arrangements are excluded from the timed weekly layout', () => {
  assert.deepEqual(layoutWeekEvents([
    { allDay: true, startTime: null, endTime: null },
    { startTime: '25:00', endTime: '26:00' },
    { startTime: '11:00', endTime: '10:00' },
  ]), []);
});
