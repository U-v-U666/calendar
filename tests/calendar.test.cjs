const { test } = require('node:test');
const assert = require('node:assert/strict');
const { monthGrid, shiftMonth, shiftDay, startOfWeek, sortEvents, eventKind, daySlots, DAY_SLOTS } = require('../app/calendar.js');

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
