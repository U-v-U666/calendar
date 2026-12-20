(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./lunar.js'));
  else root.CalenderCountdown = factory(root.CalenderLunar);
})(globalThis, function (lunar) {
  'use strict';

  function daysBetween(from, to) {
    return (Date.parse(to) - Date.parse(from)) / 86400000;
  }

  function annualDate(date, year) {
    const monthDay = date.slice(5);
    const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
    return `${String(year).padStart(4, '0')}-${monthDay === '02-29' && !leap ? '02-28' : monthDay}`;
  }

  function lunarAnnualDate(date, year) {
    const original = lunar.getLunar(date);
    if (!original) return null;
    const months = lunar.getMonths(year);
    const month = months.find(item => item.month === original.month && item.isLeapMonth === original.isLeapMonth) ||
      months.find(item => item.month === original.month && !item.isLeapMonth);
    if (!month) return null;
    return lunar.getSolar({ year, month: month.month, day: Math.min(original.day, month.days), isLeapMonth: month.isLeapMonth });
  }

  function occurrence(item, referenceDate) {
    if (item.repeat !== 'yearly' || item.date >= referenceDate) return item.date;
    if (item.dateCalendar === 'lunar') {
      const reference = lunar.getLunar(referenceDate);
      if (!reference) return null;
      const date = lunarAnnualDate(item.date, reference.year);
      return date && date >= referenceDate ? date : lunarAnnualDate(item.date, reference.year + 1);
    }
    const year = Number(referenceDate.slice(0, 4));
    const date = annualDate(item.date, year);
    return date >= referenceDate || year === 9999 ? date : annualDate(item.date, year + 1);
  }

  function forDate(items, date) {
    return items.filter(item => {
      if (item.date === date) return true;
      if (item.repeat !== 'yearly' || date < item.date) return false;
      if (item.dateCalendar !== 'lunar') return annualDate(item.date, Number(date.slice(0, 4))) === date;
      const reference = lunar.getLunar(date);
      return reference && lunarAnnualDate(item.date, reference.year) === date;
    });
  }

  function describe(item, referenceDate) {
    const date = occurrence(item, referenceDate);
    if (!date) return null;
    const days = daysBetween(referenceDate, date);
    if (item.kind === 'countup' ? days > 0 : days < 0 || (item.leadDays != null && days > item.leadDays)) return null;
    const group = days >= 0 ? 'upcoming' : 'countup';
    const label = days === 0 ? '当天' : days > 0 ? `还有 ${days} 天` : `已 ${-days} 天`;
    return { item, date, days, group, label };
  }

  function ordered(items, referenceDate) {
    const groups = { upcoming: 0, countup: 1 };
    return items.map(item => describe(item, referenceDate)).filter(Boolean).sort((a, b) =>
      Number(b.item.pinned) - Number(a.item.pinned) || groups[a.group] - groups[b.group] ||
      (a.group === 'upcoming' ? a.days - b.days : b.days - a.days) || a.item.createdAt.localeCompare(b.item.createdAt));
  }

  return { daysBetween, annualDate, occurrence, forDate, describe, ordered };
});
