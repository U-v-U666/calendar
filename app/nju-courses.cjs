const { createHash } = require('node:crypto');
const { validateDate } = require('./store.cjs');

const DEFAULT_PERIODS = [
  ['08:00', '08:50'], ['09:00', '09:50'], ['10:10', '11:00'], ['11:10', '12:00'],
  ['14:00', '14:50'], ['15:00', '15:50'], ['16:10', '17:00'], ['17:10', '18:00'],
  ['18:30', '19:20'], ['19:30', '20:20'], ['20:30', '21:20'], ['21:30', '22:20'], ['22:30', '23:20'],
];
const SEMESTER_PATTERN = /^\d{4}-\d{4}-[123]$/;

function rowsOf(payload, key) {
  const table = payload?.datas?.[key];
  if (!table || !Array.isArray(table.rows)) throw new Error('学校接口未返回预期数据，请确认已登录并进入“我的课表”。');
  return table;
}

function parseSemesters(currentPayload, semestersPayload) {
  const current = rowsOf(currentPayload, 'dqxnxq').rows[0];
  const semesters = new Map();
  for (const row of rowsOf(semestersPayload, 'cxjcs').rows) {
    const id = `${row.XN}-${row.XQ}`;
    if (!SEMESTER_PATTERN.test(id)) continue;
    const raw = typeof row.XQKSRQ === 'string' ? row.XQKSRQ.slice(0, 10) : '';
    let startDate = '';
    try { startDate = validateDate(raw); } catch {}
    semesters.set(id, { id, label: `${row.XN}学年 第${row.XQ}学期`, startDate });
  }
  if (current && SEMESTER_PATTERN.test(current.DM)) {
    const semester = semesters.get(current.DM) || { id: current.DM, startDate: '' };
    semester.label = current.MC || `${current.XNDM}学年 第${current.XQDM}学期`;
    semesters.set(current.DM, semester);
  }
  if (!semesters.size) throw new Error('没有读取到可用的学期，请重新登录后重试。');
  return { currentId: current?.DM || '', semesters: [...semesters.values()].sort((a, b) => b.id.localeCompare(a.id)) };
}

function hash(value) { return createHash('sha256').update(JSON.stringify(value)).digest('hex'); }
function clean(value) { return typeof value === 'string' || typeof value === 'number' ? String(value).trim() : ''; }

function convertCourses({ rows, semesterId, startDate, periods = DEFAULT_PERIODS }) {
  if (!SEMESTER_PATTERN.test(semesterId)) throw new Error('请选择有效的学期。');
  if (!Array.isArray(rows) || rows.length > 10000) throw new Error('课程数据数量异常。');
  const start = validateDate(startDate);
  if (!start || start < '1900-01-01' || start > '9999-12-31') throw new Error('请填写第一教学周的周一日期。');
  const monday = new Date(`${start}T00:00:00Z`);
  if (monday.getUTCDay() !== 1) throw new Error('第一教学周的起始日期必须是周一，请核对后重试。');
  if (!Array.isArray(periods) || !periods.length || periods.length > 24) throw new Error('上课节次设置有误。');
  const timePattern = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
  periods.forEach((period, index) => {
    if (!Array.isArray(period) || period.length !== 2 || !period.every(time => typeof time === 'string' && timePattern.test(time)) ||
        period[0] >= period[1] || (index && period[0] < periods[index - 1][1])) {
      throw new Error(`第 ${index + 1} 节的时间有误，请检查作息设置。`);
    }
  });
  const events = new Map();
  const warnings = [];
  const courseKeys = new Set();
  for (const row of rows) {
    if (!row || typeof row !== 'object') { warnings.push('有一条课程数据格式异常，未导入。'); continue; }
    const title = clean(row.KCM);
    const first = Number(row.KSJC), last = Number(row.JSJC), weekday = Number(row.SKXQ);
    const weeks = clean(row.SKZC);
    let reason = '';
    if (!title || title.length > 200) reason = '缺少有效课程名称';
    else if (first === 0 || last === 0) reason = '没有固定上课时间';
    else if (!Number.isInteger(first) || !Number.isInteger(last) || first < 1 || last < first || last > periods.length) reason = '节次无法识别';
    else if (!Number.isInteger(weekday) || weekday < 1 || weekday > 7) reason = '上课星期无法识别';
    else if (!/^[01]{1,60}$/.test(weeks)) reason = '教学周数据无法识别';
    if (reason) { warnings.push(`${title || '未命名课程'}：${reason}，未导入。`); continue; }
    const teacher = clean(row.JSHS || row.SKJS);
    const className = clean(row.JXBMC);
    const classIdentity = clean(row.JXBID || row.JXBH) || className;
    const courseKey = hash([classIdentity || title, clean(row.KCDM || row.KCH) || classIdentity || title, classIdentity ? '' : teacher]);
    const notes = [teacher && `教师：${teacher}`, className && `教学班：${className}`].filter(Boolean).join('\n');
    const location = [clean(row.XXXQDM_DISPLAY), clean(row.JASMC)].filter(Boolean).join(' · ');
    if (location.length > 300 || notes.length > 3000) { warnings.push(`${title}：地点或备注过长，未导入。`); continue; }
    for (let index = 0; index < weeks.length; index++) {
      if (weeks[index] !== '1') continue;
      const date = new Date(monday);
      date.setUTCDate(date.getUTCDate() + index * 7 + weekday - 1);
      const dateKey = date.toISOString().slice(0, 10);
      if (dateKey < '1900-01-01' || dateKey > '9999-12-31') throw new Error('课程日期超出支持范围。');
      const key = hash([semesterId, courseKey, weekday, first, last, index + 1]);
      const event = {
        title, date: dateKey, location, notes, allDay: false, important: false,
        startTime: periods[first - 1][0], endTime: periods[last - 1][1],
        origin: { kind: 'nju', semesterId, key, courseKey, sourceNotes: notes },
      };
      const duplicate = events.get(key);
      if (duplicate && JSON.stringify(duplicate) !== JSON.stringify(event)) throw new Error(`${title}的同一时段存在不同安排，请先在学校课表中核对。`);
      events.set(key, event);
      if (events.size > 10000) throw new Error('展开后的上课次数过多，未生成导入预览。');
      courseKeys.add(courseKey);
    }
  }
  const occurrences = [...events.values()].sort((a, b) => a.date.localeCompare(b.date) || a.startTime.localeCompare(b.startTime) || a.title.localeCompare(b.title));
  return { events: occurrences, courseCount: courseKeys.size, warnings, sourceRows: rows.length };
}

module.exports = { DEFAULT_PERIODS, SEMESTER_PATTERN, rowsOf, parseSemesters, convertCourses };
