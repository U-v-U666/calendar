const { test } = require('node:test');
const assert = require('node:assert/strict');
const { monthGrid, shiftMonth, shiftDay, startOfWeek, isoWeekNumber, categoryId, sortEvents, eventKind, daySlots, createDaySlots, normalizeSlotCount, weekDays, layoutWeekEvents, DAY_SLOTS } = require('../app/calendar.js');
const { buildCalendarEntries, entriesForDate, isEndedToday, isOngoingToday } = require('../app/calendar-entries.js');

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

test('four-slot mode keeps 06:00–22:00 in four-hour blocks while DAY_SLOTS stays on eight slots', () => {
  assert.equal(DAY_SLOTS.length, 8);
  assert.deepEqual(DAY_SLOTS[0], { start: 6, end: 8 });
  assert.deepEqual(createDaySlots(4), [
    { start: 6, end: 10 }, { start: 10, end: 14 }, { start: 14, end: 18 }, { start: 18, end: 22 },
  ]);
  assert.deepEqual(createDaySlots(8), DAY_SLOTS);
  const empty = daySlots([], { slotCount: 4 });
  assert.equal(empty.length, 4);
  assert.deepEqual(empty.map(slot => [slot.start, slot.end]), [[6, 10], [10, 14], [14, 18], [18, 22]]);
  assert.ok(empty.every(slot => slot.events.length === 0 && slot.kind === '' && slot.event === null && slot.share === 0));
  // 未声明或非法值统一回退到兼容的 8 段，不生成半途而废的中间密度。
  for (const value of [undefined, 0, 2, 6, 12, '4', null]) {
    assert.equal(normalizeSlotCount(value), 8);
    assert.equal(daySlots([], { slotCount: value }).length, 8);
  }
});

test('four-slot occupancy uses half-open intersections, ignores invalid entries and attaches outside ranges to edges', () => {
  const at = (id, startTime, endTime, extra = {}) => ({ id, allDay: false, startTime, endTime, createdAt: '2026-12-18T00:00:00Z', ...extra });
  const occupied = (events, slotCount) => daySlots(events, { slotCount })
    .map((slot, index) => (slot.events.length ? index : -1)).filter(index => index >= 0);
  assert.deepEqual(occupied([at('morning', '10:00', '12:00')], 4), [1]);
  assert.deepEqual(occupied([at('boundary', '14:00', '18:00')], 4), [2]);
  assert.deepEqual(occupied([at('cross', '09:00', '11:30')], 4), [0, 1]);
  assert.deepEqual(occupied([at('all-day', null, null, { allDay: true })], 4), []);
  assert.deepEqual(occupied([at('bad', '25:00', '26:00'), at('reverse', '12:00', '11:00'), at('empty', '', '')], 4), []);
  assert.deepEqual(occupied([at('early', '04:00', '05:30')], 4), [0]);
  assert.deepEqual(occupied([at('late', '22:30', '23:30')], 4), [3]);
  assert.deepEqual(occupied([at('early-overlap', '05:00', '07:00')], 4), [0]);
  assert.deepEqual(occupied([at('late-overlap', '21:00', '23:00')], 4), [3]);
});

test('four-slot share uses the current four-hour denominator and edge events keep their own duration', () => {
  const at = (id, startTime, endTime, extra = {}) => ({ id, allDay: false, startTime, endTime, createdAt: '2026-12-18T00:00:00Z', ...extra });
  assert.equal(daySlots([at('hour', '07:00', '08:00')])[0].share, 0.5);
  assert.equal(daySlots([at('hour', '07:00', '08:00')], { slotCount: 4 })[0].share, 0.25);
  assert.equal(daySlots([at('edge', '04:00', '05:30')])[0].share, 0.75);
  assert.equal(daySlots([at('edge', '04:00', '05:30')], { slotCount: 4 })[0].share, 0.375);
  assert.equal(daySlots([at('long-edge', '02:00', '05:30')], { slotCount: 4 })[0].share, 210 / 240);
  assert.equal(daySlots([at('late', '22:30', '23:30')], { slotCount: 4 })[3].share, 0.25);
  // 同一种类内，交集时长仍以分钟比较；4 段模式重新执行整套选取，而不是合并 8 段赢家。
  const a = at('a', '06:00', '07:00');
  const b = at('b', '09:00', '10:00');
  const c = at('c', '07:15', '08:45');
  const eight = daySlots([a, b, c]);
  assert.equal(eight[0].event.id, 'a');
  assert.equal(eight[1].event.id, 'b');
  const four = daySlots([a, b, c], { slotCount: 4 });
  assert.equal(four[0].event.id, 'c');
  assert.equal(four[0].share, 90 / 240);
  // 重要 > 课程 > 个人的判定顺序在 4 段模式复用。
  const personal = at('personal', '08:00', '10:00');
  const course = at('course', '09:00', '10:00', { origin: { kind: 'nju' } });
  const important = at('important', '09:30', '10:00', { important: true });
  assert.equal(daySlots([personal, course], { slotCount: 4 })[0].kind, 'course');
  assert.equal(daySlots([personal, course, important], { slotCount: 4 })[0].kind, 'important');
});

test('timed task projections occupy four-slot calendar cells and disappear after their plan is changed or cleared', () => {
  const task = { id: 't1', title: '计划任务', plannedDate: '2026-12-18', plannedStartTime: '14:00', plannedEndTime: '15:00', categoryId: 'study', important: false, completed: false, createdAt: '2026-12-02T00:00:00Z' };
  const taskCategories = [{ id: 'study', name: '学习', color: '#9271c2' }];
  const eventCategories = [{ id: 'personal', name: '个人', color: '#39999d' }];
  const index = buildCalendarEntries({ tasks: [task], taskCategories, eventCategories });
  const list = entriesForDate(index, '2026-12-18');
  assert.equal(list.length, 1);
  assert.equal(list[0].id, 'task:t1');
  const slots = daySlots(list, { slotCount: 4 });
  assert.equal(slots[2].event.id, 'task:t1');
  assert.equal(slots[2].share, 60 / 240);
  // 修改计划时间后投影只出现在新的时间段，原时段无残留。
  const moved = buildCalendarEntries({ tasks: [{ ...task, plannedStartTime: '10:30', plannedEndTime: '11:30' }], taskCategories, eventCategories });
  const movedSlots = daySlots(entriesForDate(moved, '2026-12-18'), { slotCount: 4 });
  assert.equal(movedSlots[1].event.id, 'task:t1');
  assert.equal(movedSlots[2].events.length, 0);
  // 清除完整时间后不再投影为占用条目。
  const cleared = buildCalendarEntries({ tasks: [{ ...task, plannedStartTime: '', plannedEndTime: '' }], taskCategories, eventCategories });
  assert.equal(entriesForDate(cleared, '2026-12-18').length, 0);
  assert.ok(daySlots(entriesForDate(cleared, '2026-12-18'), { slotCount: 4 }).every(slot => slot.events.length === 0));
});

test('ongoing and ended labels stay exclusive and only apply to timed entries on the selected day', () => {
  const base = { date: '2026-12-18', allDay: false, startTime: '14:00', endTime: '15:00' };
  const at = (hour, minute) => new Date(2026, 11, 18, hour, minute);
  assert.equal(isOngoingToday(base, '2026-12-18', at(13, 59)), false);
  assert.equal(isOngoingToday(base, '2026-12-18', at(14, 0)), true);
  assert.equal(isOngoingToday(base, '2026-12-18', at(14, 30)), true);
  assert.equal(isOngoingToday(base, '2026-12-18', at(15, 0)), false);
  assert.equal(isEndedToday(base, '2026-12-18', at(15, 0)), true);
  assert.equal(isOngoingToday(base, '2026-12-18', at(15, 0)), false);
  assert.equal(isOngoingToday({ ...base, allDay: true, startTime: null, endTime: null }, '2026-12-18', at(14, 30)), false);
  assert.equal(isOngoingToday(base, '2026-12-19', at(14, 30)), false, 'other selected days keep plain entries');
  assert.equal(isOngoingToday({ ...base, startTime: '15:00', endTime: '14:00' }, '2026-12-18', at(14, 30)), false);
});
