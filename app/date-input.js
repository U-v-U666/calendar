(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.CalenderDateInput = factory();
})(globalThis, function () {
  'use strict';

  const RANGE_ERROR = '日期须在 1900–9999 年范围内。';
  const FORMAT_ERROR = '支持 2026-12-19、12/19、明天或下周一。';
  const invalid = error => ({ date: null, error });
  const valid = date => ({ date, error: '' });

  function localToday() {
    const date = new Date();
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  }

  function absolute(year, month, day) {
    if (year < 1900 || year > 9999) return invalid(RANGE_ERROR);
    if (month < 1 || month > 12) return invalid('月份须为 1–12 月。');
    const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
    if (day < 1 || day > lastDay) return invalid(`${year} 年 ${month} 月没有 ${day} 日。`);
    return valid(`${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`);
  }

  function shift(base, offset) {
    if (!Number.isSafeInteger(offset)) return invalid(RANGE_ERROR);
    // Calendar arithmetic in UTC avoids daylight-saving changes affecting the day count.
    const date = new Date(`${base}T12:00:00Z`);
    date.setUTCDate(date.getUTCDate() + offset);
    if (!Number.isFinite(date.getTime())) return invalid(RANGE_ERROR);
    return absolute(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate());
  }

  function parseDateInput(value, { today = localToday() } = {}) {
    if (typeof value !== 'string') return invalid(FORMAT_ERROR);
    const text = value.normalize('NFKC').replace(/[\u2010-\u2015\u2212]/g, '-').trim();
    if (!text) return valid('');

    let match = text.match(/^(\d{4})\s*([./-])\s*(\d{1,2})\s*\2\s*(\d{1,2})$/);
    if (match) return absolute(Number(match[1]), Number(match[3]), Number(match[4]));
    match = text.match(/^(\d{4})(\d{2})(\d{2})$/) ||
      text.match(/^(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]$/);
    if (match) return absolute(...match.slice(1).map(Number));

    if (/^\d{2}\s*([./-])\s*\d{1,2}\s*\1\s*\d{1,2}$/.test(text) || /^\d{2}\s*年/.test(text)) {
      return invalid('请填写四位年份，例如 2026-12-19。');
    }

    if (typeof today !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(today) || absolute(...today.split('-').map(Number)).date !== today) {
      return invalid('系统基准日期无效，请填写完整日期。');
    }
    match = text.match(/^(\d{1,2})\s*[./-]\s*(\d{1,2})$/) ||
      text.match(/^(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]$/) || text.match(/^(\d{2})(\d{2})$/);
    if (match) return absolute(Number(today.slice(0, 4)), Number(match[1]), Number(match[2]));

    const relative = { 今天: 0, 今日: 0, 明天: 1, 后天: 2, 昨天: -1, 前天: -2 };
    if (Object.hasOwn(relative, text)) return shift(today, relative[text]);
    match = text.match(/^(\d+)\s*天\s*([前后])$/);
    if (match) return shift(today, Number(match[1]) * (match[2] === '前' ? -1 : 1));
    match = text.match(/^(本|这|下下|下)?\s*(?:周|星期|礼拜)\s*([一二三四五六日天1-7])$/);
    if (match) {
      const weekday = Number(match[2]) || ({ 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 日: 7, 天: 7 })[match[2]];
      const current = new Date(`${today}T12:00:00Z`).getUTCDay() || 7;
      const weeks = match[1] === '下下' ? 2 : match[1] === '下' ? 1 : 0;
      return shift(today, weekday - current + weeks * 7);
    }
    if (/^\d+$/.test(text)) return invalid('纯数字日期请使用 8 位年月日（20261219）或 4 位月日（1219）。');
    return invalid(FORMAT_ERROR);
  }

  return { parseDateInput };
});
