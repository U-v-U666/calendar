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

  function isoWeekNumber(date) {
    // Thursday determines the ISO week-year. UTC keeps the day count independent of DST.
    const thursday = new Date(date + 'T00:00:00Z');
    thursday.setUTCDate(thursday.getUTCDate() + 4 - (thursday.getUTCDay() || 7));
    const yearStart = Date.UTC(thursday.getUTCFullYear(), 0, 1);
    return Math.floor((thursday - yearStart) / 604800000) + 1;
  }

  function categoryId(event, categories) {
    const id = event?.categoryId || (event?.origin?.kind === 'nju' ? 'course' : 'personal');
    return categories && !categories.some(item => item.id === id) ? categories[0].id : id;
  }

  const DAY_START_HOUR = 6;
  const DAY_END_HOUR = 22;
  const SLOT_DURATION_HOURS = 2;
  const SLOT_MINUTES = SLOT_DURATION_HOURS * 60;
  const DAY_SLOTS = Array.from(
    { length: (DAY_END_HOUR - DAY_START_HOUR) / SLOT_DURATION_HOURS },
    (_, index) => {
      const start = DAY_START_HOUR + index * SLOT_DURATION_HOURS;
      return { start, end: start + SLOT_DURATION_HOURS };
    },
  );
  const DAY_SLOT_COUNT = DAY_SLOTS.length;
  const SLOT_COUNT_OPTIONS = [4, 8];
  const KIND_PRIORITY = { personal: 1, course: 2, important: 3 };

  // 4 段是手机日视图的可选时间分辨率；未声明或非法值始终回退到兼容的 8 段。
  function normalizeSlotCount(value) {
    return value === 4 ? 4 : DAY_SLOT_COUNT;
  }

  function createDaySlots(slotCount = DAY_SLOT_COUNT) {
    const count = normalizeSlotCount(slotCount);
    const duration = (DAY_END_HOUR - DAY_START_HOUR) / count;
    return Array.from({ length: count }, (_, index) => {
      const start = DAY_START_HOUR + index * duration;
      return { start, end: start + duration };
    });
  }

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

  function slotOverlapMinutes(event, slot) {
    const start = parseTime(event.startTime), end = parseTime(event.endTime);
    if (start === null || end === null || end <= start) return 0;
    return Math.max(0, Math.min(end, slot.end * 60) - Math.max(start, slot.start * 60));
  }

  // 同一时段有多个日程时只显示一个标记：重要程度优先，其次时段占用占比高、
  // 开始/结束时间靠前，最后按录入顺序。
  function previewRank(a, b) {
    return KIND_PRIORITY[b.kind] - KIND_PRIORITY[a.kind] ||
      b.overlap - a.overlap ||
      parseTime(a.event.startTime) - parseTime(b.event.startTime) ||
      parseTime(a.event.endTime) - parseTime(b.event.endTime) ||
      String(a.event.createdAt || '').localeCompare(String(b.event.createdAt || '')) ||
      a.order - b.order;
  }

  function daySlots(events, options = {}) {
    const slotCount = normalizeSlotCount(options && typeof options === 'object' ? options.slotCount : undefined);
    const slots = createDaySlots(slotCount).map(slot => ({ ...slot, kind: '', event: null, share: 0, events: [] }));
    for (const event of events || []) {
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
      if (!slot.events.length) continue;
      const winner = slot.events
        .map((event, order) => ({ event, order, kind: eventKind(event), overlap: slotOverlapMinutes(event, slot) }))
        .sort(previewRank)[0];
      slot.kind = winner.kind;
      slot.event = winner.event;
      // 圆点颜色深浅 = 该日程在本时段内的占比（0–1）。完全落在显示范围外的日程
      // 只会被挂到边缘时段，此时按日程自身的时长（不超过时段长度）计算占比。
      const slotMinutes = (slot.end - slot.start) * 60;
      slot.share = winner.overlap > 0
        ? winner.overlap / slotMinutes
        : Math.min(parseTime(winner.event.endTime) - parseTime(winner.event.startTime), slotMinutes) / slotMinutes;
    }
    return slots;
  }

  function weekDays(date) {
    const monday = startOfWeek(date);
    return Array.from({ length: 7 }, (_, index) => shiftDay(monday, index));
  }

  function shiftYear(date, offset) {
    const [year, month, day] = date.split('-').map(Number);
    const targetYear = year + offset;
    if (targetYear < 1900 || targetYear > 9999) return null;
    const lastDay = new Date(targetYear, month, 0).getDate();
    return `${String(targetYear).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(Math.min(day, lastDay)).padStart(2, '0')}`;
  }

  // 年度视图按自然月分组，每周从周一开始；月初月尾用 null 补齐整周。
  function yearMonths(year) {
    return Array.from({ length: 12 }, (_, index) => {
      const month = index + 1;
      const offset = (new Date(year, month - 1, 1).getDay() + 6) % 7;
      const total = new Date(year, month, 0).getDate();
      const cells = Array.from({ length: offset }, () => null);
      for (let day = 1; day <= total; day++) {
        cells.push({ date: dateKey(new Date(year, month - 1, day)), day });
      }
      while (cells.length % 7) cells.push(null);
      return { month, key: `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}`, cells };
    });
  }

  const COVERAGE_TOTAL_MINUTES = (DAY_END_HOUR - DAY_START_HOUR) * 60; // 16 小时 = 100%
  const COVERAGE_EMPTY_RGB = [255, 255, 255];
  const COVERAGE_FULL_RGB = [30, 98, 73];
  const COVERAGE_TEXT_RGB = [41, 50, 56];
  const COVERAGE_INVERSE_RGB = [255, 255, 255];

  // 汇总某天所有日程的全天时长，重叠区间只计一次；占 16 小时的比例最高为 100%。
  function dayCoverage(events) {
    const spans = [];
    for (const event of events || []) {
      if (!event || event.allDay) continue;
      const start = parseTime(event.startTime), end = parseTime(event.endTime);
      if (start === null || end === null || end <= start) continue;
      spans.push([start, end]);
    }
    spans.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    let minutes = 0, cursor = -1;
    for (const [from, to] of spans) {
      if (from >= cursor) { minutes += to - from; cursor = to; }
      else if (to > cursor) { minutes += to - cursor; cursor = to; }
    }
    return { minutes, ratio: Math.min(1, minutes / COVERAGE_TOTAL_MINUTES) };
  }

  function relativeLuminance([r, g, b]) {
    const channel = value => {
      const normalized = value / 255;
      return normalized <= 0.03928 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
  }

  function colorTriplet(value) {
    return Array.isArray(value) && value.length === 3 && value.every(Number.isFinite)
      ? value.map(channel => Math.max(0, Math.min(255, channel)))
      : null;
  }

  function contrastRatio(first, second) {
    const a = relativeLuminance(first), b = relativeLuminance(second);
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  }

  // 占用比例 0–1 线性映射为无填充到主题深色（默认深绿）；颜色足够深时改用反色文字保证可读。
  // 第二个参数可为完整色值的 RGB 数组（旧用法），或 { from, to, text, inverse } 以适配深色模式。
  function coverageShade(ratio, palette) {
    let from = COVERAGE_EMPTY_RGB, to = COVERAGE_FULL_RGB;
    let text = COVERAGE_TEXT_RGB, inverseInk = COVERAGE_INVERSE_RGB;
    if (Array.isArray(palette)) {
      to = colorTriplet(palette) || COVERAGE_FULL_RGB;
    } else if (palette && typeof palette === 'object') {
      from = colorTriplet(palette.from) || COVERAGE_EMPTY_RGB;
      to = colorTriplet(palette.to) || COVERAGE_FULL_RGB;
      text = colorTriplet(palette.text) || COVERAGE_TEXT_RGB;
      inverseInk = colorTriplet(palette.inverse) || COVERAGE_INVERSE_RGB;
    }
    const t = Math.max(0, Math.min(1, Number.isFinite(ratio) ? ratio : 0));
    const rgb = from.map((value, index) => Math.round(value + (to[index] - value) * t));
    const inverse = contrastRatio(inverseInk, rgb) >= contrastRatio(text, rgb);
    return {
      ratio: t,
      mix: Math.round(t * 10000) / 100,
      rgb,
      hex: `#${rgb.map(value => value.toString(16).padStart(2, '0')).join('')}`,
      inverse,
    };
  }

  function layoutWeekEvents(events, minimumMinutes = 0) {
    const minimum = Math.max(0, Math.min(1440, minimumMinutes));
    const items = events.filter(event => !event.allDay).map(event => {
      const start = parseTime(event.startTime), end = parseTime(event.endTime);
      if (start === null || end === null || end <= start) return null;
      const displayStart = Math.min(start, 1440 - minimum);
      return { event, start, end, displayStart, displayEnd: Math.max(end, displayStart + minimum) };
    }).filter(Boolean).sort((a, b) => a.displayStart - b.displayStart ||
      Number(b.event.important === true) - Number(a.event.important === true) || b.end - a.end ||
      String(a.event.id).localeCompare(String(b.event.id)));
    let active = [], group = [], columns = 0;
    const finishGroup = () => { group.forEach(item => { item.columns = columns; }); group = []; columns = 0; };
    for (const item of items) {
      active = active.filter(previous => previous.displayEnd > item.displayStart);
      if (!active.length && group.length) finishGroup();
      const used = new Set(active.map(previous => previous.column));
      let column = 0;
      while (used.has(column)) column++;
      item.column = column;
      active.push(item); group.push(item);
      columns = Math.max(columns, column + 1);
    }
    finishGroup();
    return items;
  }

  return {
    dateKey, monthGrid, shiftMonth, shiftDay, shiftYear, startOfWeek, isoWeekNumber, categoryId,
    sortEvents, eventKind, daySlots, createDaySlots, normalizeSlotCount, SLOT_COUNT_OPTIONS,
    weekDays, layoutWeekEvents, DAY_SLOTS,
    yearMonths, dayCoverage, coverageShade, COVERAGE_TOTAL_MINUTES,
  };
});
