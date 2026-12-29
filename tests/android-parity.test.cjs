const { test } = require('node:test');
const assert = require('node:assert/strict');
const selectors = require('../app/task-selectors.js');
const calendarEntries = require('../app/calendar-entries.js');
const dates = require('../app/calendar.js');
const countdownDocument = require('../app/core/countdown-document.cjs');
const { MobileRepository } = require('../mobile/repository.cjs');

function memoryStorage(initial = { data: null, revision: 0 }) {
  let state = structuredClone(initial);
  return {
    fail: false,
    commits: 0,
    async read() { return structuredClone(state); },
    async commit({ data, expectedRevision }) {
      this.commits++;
      if (this.fail) throw new Error('写入失败');
      if (expectedRevision !== state.revision) throw new Error('数据已变化');
      state = { data, revision: state.revision + 1 };
      return { revision: state.revision };
    },
    snapshot() { return structuredClone(state); },
  };
}
const file = value => [{ text: JSON.stringify(value) }];
const baseDate = '2026-12-24';

test('task selectors group deadlines, filter views and sort deterministically', () => {
  const tasks = [
    { id: 'overdue', title: '逾期', dueDate: '2026-12-23', categoryId: 'study', completed: false, important: false, createdAt: '2026-12-01T00:00:00Z' },
    { id: 'today', title: '今天', dueDate: '2026-12-24', categoryId: 'study', completed: false, important: true, createdAt: '2026-12-02T00:00:00Z' },
    { id: 'soon', title: '未来', dueDate: '2026-12-27', categoryId: '', completed: false, important: false, createdAt: '2026-12-03T00:00:00Z' },
    { id: 'later', title: '更晚', dueDate: '2027-01-10', categoryId: 'study', completed: false, important: false, createdAt: '2026-12-04T00:00:00Z' },
    { id: 'none', title: '无期限', dueDate: '', categoryId: '', completed: false, important: false, createdAt: '2026-12-05T00:00:00Z' },
    { id: 'done-old', title: '旧完成', dueDate: '', completed: true, completedAt: '2026-12-23T10:00:00Z', createdAt: '2026-12-01T00:00:00Z' },
    { id: 'done-new', title: '新完成', dueDate: '', completed: true, completedAt: '2026-12-24T10:00:00Z', createdAt: '2026-12-01T00:00:00Z' },
  ];
  const all = selectors.selectTasks(tasks, { baseDate });
  assert.deepEqual(all.groups.map(group => [group.key, group.items.map(task => task.id)]), [
    ['overdue', ['overdue']],
    ['today', ['today']],
    ['upcoming', ['soon']],
    ['later', ['later']],
    ['undated', ['none']],
  ]);
  assert.deepEqual(selectors.selectTasks(tasks, { view: 'upcoming', baseDate }).items.map(task => task.id), ['today', 'soon']);
  assert.deepEqual(selectors.selectTasks(tasks, { view: 'important', baseDate }).items.map(task => task.id), ['today']);
  assert.deepEqual(selectors.selectTasks(tasks, { view: 'undated', baseDate }).items.map(task => task.id), ['none']);
  assert.deepEqual(selectors.selectTasks(tasks, { view: 'completed', baseDate }).items.map(task => task.id), ['done-new', 'done-old']);
  assert.deepEqual(selectors.selectTasks(tasks, { view: 'all', categoryFilter: '', baseDate }).items.map(task => task.id), ['soon', 'none']);
  assert.equal(selectors.viewCounts(tasks, { baseDate }).all, 5);
  assert.equal(selectors.viewCounts(tasks, { baseDate }).upcoming, 2);
  assert.equal(selectors.taskGroup({ dueDate: '2026-12-31' }, baseDate), 'upcoming');
  assert.equal(selectors.taskGroup({ dueDate: '2027-01-01' }, baseDate), 'later');
  assert.deepEqual(selectors.dueLabel({ dueDate: '2026-12-23', completed: false }, baseDate), { text: '逾期 1 天', className: 'overdue', days: -1 });
  assert.equal(selectors.dueLabel({ dueDate: '2026-12-24', completed: true }, baseDate).text, '—');
  assert.deepEqual(selectors.sortTasks(tasks.filter(task => !task.completed), 'newest').slice(0, 2).map(task => task.id), ['none', 'later']);
});

test('recent completed tasks use a strict 24 hour boundary and never include future timestamps', () => {
  const now = Date.parse('2026-12-24T12:00:00Z');
  const tasks = [
    { id: 'edge', completed: true, completedAt: new Date(now - 24 * 60 * 60 * 1000).toISOString() },
    { id: 'fresh', completed: true, completedAt: new Date(now - 60 * 1000).toISOString() },
    { id: 'old', completed: true, completedAt: new Date(now - 24 * 60 * 60 * 1000 - 1).toISOString() },
    { id: 'future', completed: true, completedAt: new Date(now + 60 * 1000).toISOString() },
    { id: 'open', completed: false },
  ];
  const recent = selectors.recentCompletedTasks(tasks, now);
  assert.deepEqual(recent.map(task => task.id), ['fresh', 'edge']);
});

test('calendar entries project only fully timed task plans and preserve their source identity', () => {
  const eventCategories = [{ id: 'personal', name: '个人', color: '#39999d' }, { id: 'course', name: '课程', color: '#5387c4' }];
  const taskCategories = [{ id: 'study', name: '学习', color: '#9271c2' }];
  const events = [
    { id: 'e1', title: '重要日程', date: baseDate, allDay: false, startTime: '09:00', endTime: '10:00', important: true, createdAt: '2026-12-01T00:00:00Z' },
    { id: 'e2', title: '全天', date: baseDate, allDay: true, startTime: null, endTime: null, createdAt: '2026-12-01T00:00:00Z' },
  ];
  const tasks = [
    { id: 't1', title: '计划任务', plannedDate: baseDate, plannedStartTime: '14:00', plannedEndTime: '15:00', categoryId: 'study', important: false, completed: false, createdAt: '2026-12-02T00:00:00Z' },
    { id: 't2', title: '只有日期', plannedDate: baseDate, categoryId: 'study', important: true, completed: false, createdAt: '2026-12-02T00:00:00Z' },
    { id: 't3', title: '没有计划', categoryId: 'study', important: true, completed: false, createdAt: '2026-12-02T00:00:00Z' },
    { id: 't4', title: '重要计划', plannedDate: baseDate, plannedStartTime: '11:00', plannedEndTime: '12:00', categoryId: 'study', important: true, completed: false, createdAt: '2026-12-02T00:00:00Z' },
  ];
  const index = calendarEntries.buildCalendarEntries({ events, tasks, eventCategories, taskCategories });
  const list = index.byDate.get(baseDate);
  assert.equal(list.length, 4);
  const projection = list.find(entry => entry.id === 'task:t1');
  assert.equal(projection.taskId, 't1');
  assert.equal(projection.entryType, 'task');
  assert.equal(projection.color, '#9271c2');
  assert.equal(list.some(entry => entry.taskId === 't2'), false);
  assert.equal(list.some(entry => entry.taskId === 't3'), false);
  assert.ok(list.findIndex(entry => entry.allDay) < list.findIndex(entry => entry.id === 'e1'));
  const slots = dates.daySlots(list);
  assert.ok(slots.some(slot => slot.event?.id === 'task:t1'));
  assert.ok(slots.some(slot => slot.event?.id === 'task:t4' && slot.kind === 'important'));
  const ended = calendarEntries.isEndedToday({ date: baseDate, allDay: false, endTime: '09:00' }, baseDate, new Date('2026-12-24T09:00:00'));
  assert.equal(ended, true);
  assert.equal(calendarEntries.isEndedToday({ date: '2026-12-25', allDay: false, endTime: '09:00' }, baseDate, new Date('2026-12-24T10:00:00')), false);
});

test('countdown document validates commands and preserves values on update', () => {
  let items = [];
  items = countdownDocument.applyCommand(items, { type: 'create', title: '里程碑', date: '2026-12-24', kind: 'countdown', repeat: 'yearly', leadDays: 7, pinned: true, color: '#c75b55', notes: '备注' }, () => 'id-1', () => '2026-12-01T00:00:00Z');
  assert.equal(items[0].id, 'id-1');
  items = countdownDocument.applyCommand(items, { type: 'pin', id: 'id-1' });
  assert.equal(items[0].pinned, false);
  items = countdownDocument.applyCommand(items, { type: 'update', id: 'id-1', title: '新名称', date: '2026-12-25', dateCalendar: 'lunar', kind: 'countdown', repeat: 'none', leadDays: null, pinned: true, color: null, notes: '' });
  assert.equal(items[0].title, '新名称');
  assert.equal(items[0].dateCalendar, 'lunar');
  items = countdownDocument.applyCommand(items, { type: 'update', id: 'id-1', title: '新名称', date: '2026-12-25', dateCalendar: null, kind: 'countdown', repeat: 'none', leadDays: null, pinned: true, color: null, notes: '' });
  assert.equal('dateCalendar' in items[0], false);
  assert.throws(() => countdownDocument.applyCommand(items, { type: 'create', title: '重复类型', date: '2026-12-25', kind: 'countup', repeat: 'yearly', leadDays: null, pinned: false, color: null, notes: '' }), /重复周期/);
  items = countdownDocument.applyCommand(items, { type: 'delete', id: 'id-1' });
  assert.equal(items.length, 0);
});

test('mobile v1 snapshots migrate transactionally to v2 and failed migration keeps old data', async () => {
  const source = memoryStorage();
  const repo = new MobileRepository(source);
  await repo.mutate('tasks', { type: 'create', title: '旧任务' });
  const legacy = JSON.parse(source.snapshot().data);
  delete legacy.countdowns;
  legacy.version = 1;
  const oldData = JSON.stringify(legacy);
  const storage = memoryStorage({ data: oldData, revision: 3 });
  const migrated = await new MobileRepository(storage).read();
  assert.equal(migrated.tasks.tasks[0].title, '旧任务');
  assert.deepEqual(migrated.countdowns, { version: 1, items: [] });
  const saved = JSON.parse(storage.snapshot().data);
  assert.equal(saved.version, 2);
  assert.deepEqual(saved.countdowns, { version: 1, items: [] });

  const failing = memoryStorage({ data: oldData, revision: 7 });
  failing.fail = true;
  const retrying = new MobileRepository(failing);
  await assert.rejects(retrying.read(), /写入失败/);
  await assert.rejects(retrying.read(), /写入失败/);
  assert.equal(failing.commits, 2, 'the same repository must actually retry the migration');
  assert.equal(failing.snapshot().data, oldData);
  assert.equal(failing.snapshot().revision, 7);
  failing.fail = false;
  const recovered = await retrying.read();
  assert.equal(recovered.tasks.tasks[0].title, '旧任务');
  assert.equal(failing.commits, 3);
  assert.equal(failing.snapshot().revision, 8);
  assert.equal(JSON.parse(failing.snapshot().data).version, 2);
  assert.deepEqual(JSON.parse(failing.snapshot().data).countdowns, { version: 1, items: [] });
});

test('mobile v2 snapshots keep countdowns across edits and support compatible and complete backups', async () => {
  const storage = memoryStorage();
  const repo = new MobileRepository(storage);
  await repo.mutate('tasks', { type: 'create', title: '任务' });
  await repo.mutate('countdowns', { type: 'create', title: '特殊日', date: '2026-12-24', kind: 'countdown', repeat: 'yearly', leadDays: null, pinned: false, color: null, notes: '' });
  const state = await repo.mutate('events', { type: 'create', title: '日程', date: '2026-12-24', allDay: true });
  assert.equal(state.countdowns.items.length, 1);
  assert.equal((await new MobileRepository(storage).read()).countdowns.items.length, 1);

  const compatible = await repo.exportBackup();
  assert.equal(compatible.version, 1);
  assert.equal('countdowns' in compatible, false);
  const target = new MobileRepository(memoryStorage());
  await target.mutate('countdowns', { type: 'create', title: '已有特殊日', date: '2026-12-26', kind: 'countdown', repeat: 'none', leadDays: null, pinned: false, color: null, notes: '' });
  const counts = await target.prepareImport(file(compatible));
  assert.equal(counts.countdowns, undefined);
  await target.importBackup();
  assert.equal((await target.read()).countdowns.items[0].title, '已有特殊日');

  const complete = await repo.exportBackupV2();
  assert.equal(complete.version, 2);
  assert.equal(complete.countdowns.items.length, 1);
  const target2 = new MobileRepository(memoryStorage());
  await target2.mutate('countdowns', { type: 'create', title: '保留', date: '2026-12-27', kind: 'countdown', repeat: 'none', leadDays: null, pinned: false, color: null, notes: '' });
  const completeCounts = await target2.prepareImport(file(complete));
  assert.equal(completeCounts.countdowns, 1);
  const imported = await target2.importBackup();
  assert.equal(imported.countdowns.items.length, 2);
  assert.ok(imported.countdowns.items.some(item => item.title === '保留'));
  assert.ok(imported.countdowns.items.some(item => item.title === '特殊日'));
  const repeatCounts = await target2.prepareImport(file(complete));
  assert.equal(repeatCounts.countdowns, 0);
  assert.equal(repeatCounts.skippedCountdowns, 1);
  await target2.cancelImport();
  await assert.rejects(new MobileRepository(memoryStorage()).prepareImport(file({ ...complete, version: 3 })), /不支持|内容不完整/);
});
