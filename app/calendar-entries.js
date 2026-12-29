(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    const dates = require('./calendar.js');
    module.exports = factory(dates);
  } else root.CalenderCalendarEntries = factory(root.CalenderDates);
})(globalThis, function (dates) {
  'use strict';

  const FALLBACK_COLOR = '#929da7';

  function categoryFor(items, id) {
    return (items || []).find(item => item.id === id);
  }

  function eventColor(event, categories) {
    if (typeof event?.color === 'string' && /^#[0-9a-f]{6}$/i.test(event.color)) return event.color;
    const id = dates.categoryId(event, categories);
    return categoryFor(categories, id)?.color || FALLBACK_COLOR;
  }

  function taskColor(task, categories) {
    return categoryFor(categories, task.categoryId || '')?.color || FALLBACK_COLOR;
  }

  function eventEntry(event, eventCategories) {
    return {
      ...event,
      id: event.id,
      entryType: 'event',
      categoryId: dates.categoryId(event, eventCategories),
      color: eventColor(event, eventCategories),
      kind: dates.eventKind(event),
    };
  }

  // Timed task plans are display-only entries. The task remains the single
  // persisted record, so edits/deletes/date changes never fork its data.
  function taskEntry(task, taskCategories) {
    if (!task || !task.plannedDate || !task.plannedStartTime || !task.plannedEndTime) return null;
    return {
      id: `task:${task.id}`,
      taskId: task.id,
      entryType: 'task',
      title: task.title,
      date: task.plannedDate,
      startTime: task.plannedStartTime,
      endTime: task.plannedEndTime,
      allDay: false,
      important: task.important === true,
      createdAt: task.createdAt,
      updatedAt: task.updatedAt || task.createdAt,
      categoryId: task.categoryId || '',
      color: taskColor(task, taskCategories),
      kind: task.important ? 'important' : 'personal',
      location: '',
      notes: task.notes || '',
      completed: task.completed === true,
    };
  }

  function buildCalendarEntries({ events = [], tasks = [], eventCategories = [], taskCategories = [] } = {}) {
    const entries = [
      ...events.map(event => eventEntry(event, eventCategories)),
      ...tasks.map(task => taskEntry(task, taskCategories)).filter(Boolean),
    ];
    const byDate = new Map();
    for (const entry of entries) {
      if (!entry.date) continue;
      if (!byDate.has(entry.date)) byDate.set(entry.date, []);
      byDate.get(entry.date).push(entry);
    }
    for (const [date, list] of byDate) byDate.set(date, dates.sortEvents(list));
    return { entries, byDate };
  }

  function entriesForDate(index, date, { importantFirst = false } = {}) {
    const list = index?.byDate?.get(date) || [];
    return importantFirst ? dates.sortEvents(list, true) : [...list];
  }

  function minutesOf(value) {
    const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(typeof value === 'string' ? value : '');
    return match ? Number(match[1]) * 60 + Number(match[2]) : null;
  }

  // Only the selected "today" gets the ended treatment; all-day entries never do.
  function isEndedToday(entry, date, now = new Date()) {
    if (!entry || entry.date !== date || entry.allDay) return false;
    const end = minutesOf(entry.endTime);
    if (end === null) return false;
    return now.getHours() * 60 + now.getMinutes() >= end;
  }

  // 进行中只在“今天”的定时条目上出现，半开区间与日程时间规则一致。
  function isOngoingToday(entry, date, now = new Date()) {
    if (!entry || entry.date !== date || entry.allDay) return false;
    const start = minutesOf(entry.startTime);
    const end = minutesOf(entry.endTime);
    if (start === null || end === null || end <= start) return false;
    const current = now.getHours() * 60 + now.getMinutes();
    return current >= start && current < end;
  }

  return {
    FALLBACK_COLOR, categoryFor, eventColor, taskColor, eventEntry, taskEntry,
    buildCalendarEntries, entriesForDate, minutesOf, isEndedToday, isOngoingToday,
  };
});
