(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.CalenderDates = factory();
})(globalThis, function () {
  'use strict';

  function dateKey(date) {
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  }

  function monthGrid(year, month) {
    const first = new Date(year, month - 1, 1);
    const offset = (first.getDay() + 6) % 7;
    return Array.from({ length: 42 }, (_, index) => {
      const date = new Date(year, month - 1, 1 - offset + index);
      return {
        date: dateKey(date), day: date.getDate(), inMonth: date.getMonth() === month - 1,
        disabled: date.getFullYear() < 1900 || date.getFullYear() > 9999,
      };
    });
  }

  function shiftMonth(date, offset) {
    const [year, month, day] = date.split('-').map(Number);
    const target = new Date(year, month - 1 + offset, 1);
    if (target.getFullYear() < 1900 || target.getFullYear() > 9999) return null;
    const lastDay = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate();
    target.setDate(Math.min(day, lastDay));
    return dateKey(target);
  }

  function shiftDay(date, offset) {
    const [year, month, day] = date.split('-').map(Number);
    const target = new Date(year, month - 1, day + offset);
    return target.getFullYear() < 1900 || target.getFullYear() > 9999 ? null : dateKey(target);
  }

  function startOfWeek(date) {
    const [year, month, day] = date.split('-').map(Number);
    const weekday = (new Date(year, month - 1, day).getDay() + 6) % 7;
    return shiftDay(date, -weekday);
  }

  const DAY_START_HOUR = 6;
  const DAY_END_HOUR = 22;
  const SLOT_DURATION_HOURS = 2;
  const DAY_SLOTS = Array.from(
    { length: (DAY_END_HOUR - DAY_START_HOUR) / SLOT_DURATION_HOURS },
    (_, index) => {
      const start = DAY_START_HOUR + index * SLOT_DURATION_HOURS;
      return { start, end: start + SLOT_DURATION_HOURS };
    },
  );
  const KIND_PRIORITY = { personal: 1, course: 2, important: 3 };

  function sortEvents(events, importantFirst = false) {
    return [...events].sort((a, b) => (importantFirst ? Number(b.important === true) - Number(a.important === true) : 0) ||
      Number(b.allDay) - Number(a.allDay) ||
      (a.startTime || '').localeCompare(b.startTime || '') || a.createdAt.localeCompare(b.createdAt));
  }

  function eventKind(event) {
    if (event.important === true) return 'important';
    if (event.origin?.kind === 'nju') return 'course';
    return 'personal';
  }

  function parseTime(value) {
    const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(typeof value === 'string' ? value : '');
    return match ? Number(match[1]) * 60 + Number(match[2]) : null;
  }

  function daySlots(events) {
    const slots = DAY_SLOTS.map(slot => ({ ...slot, kind: '', events: [] }));
    for (const event of events) {
      if (event.allDay) continue;
      const start = parseTime(event.startTime);
      const end = parseTime(event.endTime);
      if (start === null || end === null || end <= start) continue;
      const matched = [];
      slots.forEach((slot, index) => {
        if (start < slot.end * 60 && end > slot.start * 60) matched.push(index);
      });
      if (!matched.length) matched.push(start < DAY_START_HOUR * 60 ? 0 : slots.length - 1);
      for (const index of matched) slots[index].events.push(event);
    }
    for (const slot of slots) {
      for (const event of slot.events) {
        const kind = eventKind(event);
        if (!slot.kind || KIND_PRIORITY[kind] > KIND_PRIORITY[slot.kind]) slot.kind = kind;
      }
    }
    return slots;
  }

  return { dateKey, monthGrid, shiftMonth, shiftDay, startOfWeek, sortEvents, eventKind, daySlots, DAY_SLOTS };
});
