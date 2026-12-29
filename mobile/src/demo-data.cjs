const dates = require('../../app/calendar.js');
const lunar = require('../../app/lunar.js');
const { FORMAT, normalizeDocuments } = require('../../app/core/backup.cjs');

const PREFIX = '【演示】';

async function digest(value) {
  const bytes = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('');
}

// Return an ordinary additive backup. No storage or user preferences are changed.
async function createMobileDemoBackup({ now = new Date(), anchorDate = dates.dateKey(now) } = {}) {
  if (!(now instanceof Date) || !Number.isFinite(now.getTime()) ||
      !/^\d{4}-\d{2}-\d{2}$/.test(anchorDate) || dates.shiftDay(anchorDate, 0) !== anchorDate ||
      anchorDate < '1900-02-01' || anchorDate > '9998-12-15') {
    throw new Error('请选择 1900-02-01 至 9998-12-15 之间的有效演示日期。');
  }
  const day = offset => dates.shiftDay(anchorDate, offset);
  const createdAt = new Date(now.getTime() - 7 * 86400000).toISOString();
  const note = '虚构演示样例，可自由编辑或删除。';
  const events = [];
  const tasks = [];
  const countdowns = [];
  const id = (kind, date, key) => `mobile-demo-v1:${kind}:${date}:${key}`;

  async function event(offset, key, title, options = {}) {
    const date = day(offset);
    const { course = false, ...fields } = options;
    const item = {
      id: id('event', date, key), title: PREFIX + title, date,
      categoryId: 'personal', allDay: false, startTime: '09:00', endTime: '10:00',
      important: false, location: '', notes: note, createdAt, updatedAt: createdAt,
      ...fields,
    };
    if (item.allDay) item.startTime = item.endTime = null;
    if (course) {
      const year = Number(date.slice(0, 4));
      const autumn = Number(date.slice(5, 7)) >= 8;
      item.categoryId = 'course';
      item.notes = `${note}\n课程与教室均为虚构，不是真实学校课表。`;
      item.origin = {
        kind: 'nju', semesterId: autumn ? `${year}-${year + 1}-1` : `${year - 1}-${year}-2`,
        key: await digest(`mobile-demo:${date}:${key}`),
        courseKey: await digest(`mobile-demo-course:${key}`), sourceNotes: item.notes,
      };
    }
    events.push(item);
  }

  function task(key, title, options = {}) {
    tasks.push({
      id: id('task', anchorDate, key), title: PREFIX + title, categoryId: 'task-study',
      dueDate: '', plannedDate: '', important: false, completed: false, completedAt: null,
      notes: note, createdAt, ...options,
    });
  }

  function special(key, title, offset, options = {}) {
    countdowns.push({
      id: id('special', anchorDate, key), title: PREFIX + title, date: day(offset),
      kind: 'countdown', repeat: 'none', leadDays: 7, pinned: false,
      color: '#c75b55', notes: note, createdAt, ...options,
    });
  }

  await event(-2, 'photo-walk', '校园摄影', { categoryId: 'activity', startTime: '16:00', endTime: '17:30', location: '校园步道' });
  await event(0, 'open-day', '校园开放日', { categoryId: 'activity', allDay: true, location: '全校区' });
  await event(0, 'data-structures', '数据结构', { course: true, startTime: '08:00', endTime: '09:40', location: '教学楼 201' });
  await event(0, 'project-review', '项目评审', {
    categoryId: 'work', important: true, startTime: '10:00', endTime: '11:00', location: '线上会议',
    notes: `${note}\n准备演示文稿和本周进度。\n讨论界面布局、日期显示与下一步计划。`,
  });
  await event(0, 'reading', '阅读与笔记整理', { startTime: '13:30', endTime: '14:30', location: '图书馆' });
  await event(0, 'badminton', '羽毛球', { categoryId: 'sport', startTime: '17:30', endTime: '18:30', location: '体育馆' });
  await event(0, 'daily-review', '整理今日学习与项目进展', { startTime: '20:00', endTime: '21:00' });
  await event(1, 'linear-algebra', '线性代数', { course: true, startTime: '08:00', endTime: '09:40', location: '教学楼 302' });
  await event(1, 'group-project', '小组协作', { categoryId: 'work', startTime: '14:00', endTime: '15:30', location: '研讨室' });
  await event(1, 'topic-discussion', '课题讨论', { categoryId: 'work', important: true, startTime: '14:30', endTime: '15:15', location: '线上会议' });
  await event(2, 'focus-work', '项目集中工作', { categoryId: 'work', startTime: '09:00', endTime: '11:00' });
  await event(2, 'evening-walk', '晚间散步', { categoryId: 'sport', startTime: '19:00', endTime: '20:00' });
  await event(3, 'volunteer-day', '志愿活动', { categoryId: 'activity', allDay: true, location: '社区活动中心' });
  await event(4, 'lunch', '朋友午餐', { startTime: '12:00', endTime: '12:40', location: '校园餐厅' });
  await event(6, 'milestone', '项目阶段汇报', { categoryId: 'work', important: true, startTime: '10:00', endTime: '11:00' });
  await event(7, 'data-structures', '数据结构', { course: true, startTime: '08:00', endTime: '09:40', location: '教学楼 201' });

  task('overdue', '补交阅读报告', { dueDate: day(-1), important: true });
  task('today', '整理今日笔记', { dueDate: anchorDate, plannedDate: anchorDate });
  task('timed-today', '准备演示资料', { categoryId: 'task-work', dueDate: day(2), plannedDate: anchorDate, plannedStartTime: '15:00', plannedEndTime: '16:00' });
  task('timed-tomorrow', '完成小组方案', { categoryId: 'task-work', dueDate: day(1), plannedDate: day(1), plannedStartTime: '10:30', plannedEndTime: '11:30', important: true });
  task('upcoming', '准备下次课程练习', { dueDate: day(3), plannedDate: day(2), plannedStartTime: '11:00', plannedEndTime: '12:00' });
  task('later', '整理本月学习资料', { dueDate: day(12), plannedDate: day(7) });
  task('undated', '尝试一个新的兴趣项目', { categoryId: 'task-life' });
  task('recent-completed', '完成晨间阅读', { dueDate: anchorDate, completed: true, completedAt: new Date(now.getTime() - 30 * 60000).toISOString() });
  task('old-completed', '归档上周资料', { dueDate: day(-3), completed: true, completedAt: new Date(now.getTime() - 3 * 86400000).toISOString() });
  task('long-notes', '梳理本周学习目标与项目进度并准备下一阶段安排', {
    categoryId: 'task-work', dueDate: day(5), plannedDate: day(3),
    notes: `${note}\n一、检查已经完成的工作。\n二、整理仍需跟进的事项。\n三、为下周安排时间。`,
  });

  special('milestone', '项目里程碑', 6, { pinned: true });
  special('reading-start', '开始坚持阅读', -30, { kind: 'countup', leadDays: null, pinned: true, color: '#277457' });
  special('anniversary', '纪念日', 10, { repeat: 'yearly', leadDays: 14, color: '#9271c2', ...(lunar.getLunar(day(10)) ? { dateCalendar: 'lunar' } : {}) });

  const defaults = await normalizeDocuments({});
  const documents = await normalizeDocuments({
    events: { ...defaults.events, events }, tasks: { ...defaults.tasks, tasks },
  });
  return { format: FORMAT, version: 2, exportedAt: now.toISOString(), ...documents, countdowns: { version: 1, items: countdowns } };
}

module.exports = { createMobileDemoBackup };
