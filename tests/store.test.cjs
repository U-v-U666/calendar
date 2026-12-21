const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { TaskStore } = require('../app/store.cjs');
const { EventStore } = require('../app/event-store.cjs');

async function store() {
  const root = path.join(__dirname, '..', '.test-data');
  await fs.mkdir(root, { recursive: true });
  return new TaskStore(await fs.mkdtemp(path.join(root, 'store-')));
}

test('mutations persist and concurrent creation keeps every task', async () => {
  const data = await store();
  assert.deepEqual(await data.read(), []);
  await Promise.all(Array.from({ length: 12 }, (_, index) => data.mutate({ type: 'create', title: `任务 ${index}` })));
  const tasks = await data.read();
  assert.equal(tasks.length, 12);
  assert.equal(new Set(tasks.map(task => task.id)).size, 12);
  assert.deepEqual(await new TaskStore(path.dirname(data.file)).read(), tasks);
});

test('completion, editing, starring, deletion, and undo survive restart', async () => {
  const data = await store();
  const [task] = await data.mutate({ type: 'create', title: '  写初稿  ', dueDate: '2026-12-18' });
  assert.equal(task.title, '写初稿');
  await data.mutate({ type: 'star', id: task.id });
  let [updated] = await data.mutate({ type: 'toggle', id: task.id });
  assert.equal(updated.completed, true);
  assert.ok(updated.completedAt);
  assert.equal(updated.important, true);
  [updated] = await data.mutate({ type: 'toggle', id: task.id });
  assert.equal(updated.completedAt, null);
  [updated] = await data.mutate({ type: 'update', id: task.id, title: '改初稿', dueDate: '', important: true });
  assert.deepEqual(await data.mutate({ type: 'delete', id: task.id }), []);
  await data.mutate({ type: 'restore', task: updated, index: 0 });
  await data.mutate({ type: 'restore', task: updated, index: 0 });
  assert.deepEqual(await new TaskStore(path.dirname(data.file)).read(), [updated]);
});

test('invalid input leaves existing data intact and queue recovers', async () => {
  const data = await store();
  await data.mutate({ type: 'create', title: '保留的任务' });
  const before = await fs.readFile(data.file, 'utf8');
  for (const title of ['', '  ', 'x'.repeat(201), null]) {
    await assert.rejects(data.mutate({ type: 'create', title }));
  }
  for (const dueDate of ['2026-02-30', '2026-13-01', '明天']) {
    await assert.rejects(data.mutate({ type: 'create', title: '无效日期', dueDate }));
  }
  assert.equal(await fs.readFile(data.file, 'utf8'), before);
  await data.mutate({ type: 'create', title: '后来新增' });
  assert.equal((await data.read()).length, 2);
});

test('corrupted files are preserved and never overwritten', async () => {
  const data = await store();
  const broken = '{broken json';
  await fs.writeFile(data.file, broken);
  await assert.rejects(data.read(), /原文件已保留/);
  await assert.rejects(data.mutate({ type: 'create', title: '新任务' }), /原文件已保留/);
  assert.equal(await fs.readFile(data.file, 'utf8'), broken);
});

test('write failure does not change in-memory state', async () => {
  const data = await store();
  await data.mutate({ type: 'create', title: '保留' });
  const before = await data.read();
  await fs.mkdir(`${data.file}.tmp`);
  await assert.rejects(data.mutate({ type: 'create', title: '保存失败' }));
  assert.deepEqual(await data.read(), before);
});

test('inconsistent completion timestamps are rejected on load', async () => {
  const data = await store();
  const tasks = await data.mutate({ type: 'create', title: '检查完成状态' });
  tasks[0].completed = true;
  await fs.writeFile(data.file, JSON.stringify({ version: 1, tasks }));
  await assert.rejects(new TaskStore(path.dirname(data.file)).read(), /原文件已保留/);
});

test('legacy tasks load as unclassified and can be categorized without changing their existing fields', async () => {
  const data = await store();
  const { categoryId, plannedDate, notes, ...legacy } = (await data.mutate({ type: 'create', title: '旧任务', dueDate: '2026-12-19', important: true }))[0];
  await fs.writeFile(data.file, JSON.stringify({ version: 1, tasks: [legacy] }));
  const reopened = new TaskStore(path.dirname(data.file));
  assert.deepEqual(await reopened.read(), [{ ...legacy, notes: '', categoryId: '', plannedDate: '' }]);
  const study = reopened.categories.find(item => item.name === '学习');
  await reopened.mutate({ type: 'update', id: legacy.id, title: legacy.title, dueDate: legacy.dueDate, important: true, categoryId: study.id });
  assert.deepEqual(await new TaskStore(path.dirname(data.file)).read(), [{ ...legacy, notes: '', categoryId: study.id, plannedDate: '' }]);
});

test('task notes persist independently, survive unrelated mutations, and can be edited or cleared', async () => {
  const data = await store();
  const [first] = await data.mutate({ type: 'create', title: '带备注', notes: '  第一行\n第二行  ', dueDate: '2026-12-22' });
  assert.equal(first.notes, '第一行\n第二行');
  const [second] = await data.mutate({ type: 'create', title: '另一条', notes: '只属于另一条' });
  assert.equal(second.notes, '只属于另一条');
  assert.deepEqual(await new TaskStore(path.dirname(data.file)).read(), [second, first]);

  await data.mutate({ type: 'star', id: first.id });
  await data.mutate({ type: 'toggle', id: first.id });
  await data.mutate({ type: 'schedule', id: first.id, plannedDate: '2026-12-21' });
  let tasks = await data.read();
  assert.equal(tasks.find(task => task.id === first.id).notes, '第一行\n第二行');
  assert.equal(tasks.find(task => task.id === second.id).notes, '只属于另一条');

  let [updated] = (await data.mutate({ type: 'update', id: first.id, title: first.title, dueDate: first.dueDate, important: true, notes: ' 更新后的备注 ' })).filter(task => task.id === first.id);
  assert.equal(updated.notes, '更新后的备注');
  assert.equal(updated.plannedDate, '2026-12-21');
  assert.equal((await data.read()).find(task => task.id === second.id).notes, '只属于另一条');

  [updated] = (await data.mutate({ type: 'update', id: second.id, title: second.title, notes: '   \n ' })).filter(task => task.id === second.id);
  assert.equal(updated.notes, '');

  const beforeDelete = (await data.read()).find(task => task.id === first.id);
  await data.mutate({ type: 'delete', id: first.id });
  await data.mutate({ type: 'restore', task: beforeDelete, index: 0 });
  assert.equal((await data.read()).find(task => task.id === first.id).notes, '更新后的备注');
  assert.deepEqual(await new TaskStore(path.dirname(data.file)).read(), await data.read());
});

test('invalid task notes are rejected without changing saved data and legacy records default to empty', async () => {
  const data = await store();
  const [task] = await data.mutate({ type: 'create', title: '保留备注', notes: '原始备注' });
  const before = await fs.readFile(data.file, 'utf8');
  for (const notes of ['x'.repeat(3001), ['备注'], 42, true]) {
    await assert.rejects(data.mutate({ type: 'create', title: '无效', notes }), /备注最多 3000 个字/);
    await assert.rejects(data.mutate({ type: 'update', id: task.id, title: task.title, notes }), /备注最多 3000 个字/);
  }
  assert.equal(await fs.readFile(data.file, 'utf8'), before);
  const [max] = await data.mutate({ type: 'create', title: '边界', notes: 'x'.repeat(3000) });
  assert.equal(max.notes.length, 3000);
  const [legacy] = await data.mutate({
    type: 'replaceAll',
    tasks: [{ id: 'legacy-1', title: '旧版记录', important: false, completed: false, createdAt: new Date().toISOString(), completedAt: null }],
  });
  assert.equal(legacy.notes, '');
});

test('task planning supports creation, moves, completion, clearing and undo without changing deadlines or categories', async () => {
  const data = await store();
  const [task] = await data.mutate({ type: 'create', title: '学习', dueDate: '2026-12-25', plannedDate: '2026-12-19', categoryId: 'task-study' });
  assert.equal(task.plannedDate, '2026-12-19');
  const [moved] = await data.mutate({ type: 'schedule', id: task.id, plannedDate: '2026-12-22' });
  assert.deepEqual(moved, { ...task, plannedDate: '2026-12-22' });
  await assert.rejects(data.mutate({ type: 'schedule', id: task.id, plannedDate: '2026-02-30' }));
  await assert.rejects(data.mutate({ type: 'schedule', id: task.id, plannedDate: '1899-12-31' }));
  const [completed] = await data.mutate({ type: 'toggle', id: task.id });
  const [cleared] = await data.mutate({ type: 'schedule', id: task.id, plannedDate: '' });
  assert.deepEqual(cleared, { ...completed, plannedDate: '' });
  await data.mutate({ type: 'replaceAll', tasks: [completed], categories: data.categories });
  assert.deepEqual(await new TaskStore(path.dirname(data.file)).read(), [completed]);
  const [updated] = await data.mutate({ type: 'update', id: task.id, title: '学习', dueDate: task.dueDate, categoryId: task.categoryId, important: true });
  assert.equal(updated.plannedDate, completed.plannedDate);
});

test('task categories are independent, persist, transfer completed and active tasks, and support snapshot undo', async () => {
  const data = await store();
  const events = new EventStore(path.dirname(data.file));
  const [event] = await events.mutate({ type: 'create', title: '会议', date: '2026-12-19', allDay: true, categoryId: 'work' });
  const eventCategories = structuredClone(events.categories);
  const work = data.categories.find(item => item.name === '工作');
  await data.mutate({ type: 'saveCategory', id: work.id, name: '项目', color: '#CE6D8E' });
  await data.mutate({ type: 'saveCategory', name: '工作', color: '#5387c4' });
  const replacement = data.categories.find(item => item.name === '工作');
  const [active] = await data.mutate({ type: 'create', title: '准备报告', categoryId: work.id });
  const [completed] = await data.mutate({ type: 'create', title: '提交文件', categoryId: work.id });
  await data.mutate({ type: 'toggle', id: completed.id });
  const snapshot = { tasks: await data.read(), categories: structuredClone(data.categories) };
  assert.equal(snapshot.categories.find(item => item.id === work.id).color, '#ce6d8e');
  const persisted = new TaskStore(path.dirname(data.file));
  assert.deepEqual(await persisted.read(), snapshot.tasks);
  assert.deepEqual(persisted.categories, snapshot.categories);
  await assert.rejects(data.mutate({ type: 'update', id: active.id, title: active.title, categoryId: 'work' }), /待办分类不存在/);
  await assert.rejects(data.mutate({ type: 'saveCategory', name: '工作', color: '#123456' }), /同名/);
  await assert.rejects(data.mutate({ type: 'deleteCategory', id: work.id, targetId: work.id }));
  const moved = await data.mutate({ type: 'deleteCategory', id: work.id, targetId: replacement.id });
  assert.ok(moved.every(task => task.categoryId === replacement.id));
  assert.equal(moved.find(task => task.id === completed.id).completed, true);
  await data.mutate({ type: 'replaceAll', ...snapshot });
  assert.deepEqual(await data.read(), snapshot.tasks);
  assert.deepEqual(data.categories, snapshot.categories);
  const uncategorized = await data.mutate({ type: 'deleteCategory', id: work.id, targetId: '' });
  assert.ok(uncategorized.every(task => task.categoryId === ''));
  const reopenedEvents = new EventStore(path.dirname(data.file));
  assert.deepEqual(await reopenedEvents.read(), [event]);
  assert.deepEqual(reopenedEvents.categories, eventCategories);
});

test('completing an unplanned task on a selected date matches scheduling it there and then toggling', async () => {
  const data = await store();
  const date = '2026-12-21';
  const [direct] = await data.mutate({ type: 'create', title: '直接完成' });
  const [staged] = await data.mutate({ type: 'create', title: '先安排再完成' });
  const done = (await data.mutate({ type: 'toggle', id: direct.id, plannedDate: date })).find(task => task.id === direct.id);
  await data.mutate({ type: 'schedule', id: staged.id, plannedDate: date });
  const completed = (await data.mutate({ type: 'toggle', id: staged.id })).find(task => task.id === staged.id);
  assert.equal(done.plannedDate, date);
  assert.equal(done.completed, true);
  assert.ok(done.completedAt);
  const shape = task => ({ ...task, id: '', title: '', createdAt: '', completedAt: '' });
  assert.deepEqual(shape(done), shape(completed));
  const pending = (await data.mutate({ type: 'create', title: '非法日期' })).find(task => task.title === '非法日期');
  await assert.rejects(data.mutate({ type: 'toggle', id: pending.id, plannedDate: '2026-02-30' }));
  assert.equal((await data.read()).find(task => task.id === pending.id).completed, false);
});

test('timed task plans persist, validate both times, and follow task moves and undo', async () => {
  const data = await store();
  const fields = { title: '写报告', dueDate: '2026-12-25', plannedDate: '2026-12-21', plannedStartTime: '09:30', plannedEndTime: '11:00' };
  const [task] = await data.mutate({ type: 'create', ...fields });
  assert.deepEqual(await new TaskStore(path.dirname(data.file)).read(), [task]);
  const before = await fs.readFile(data.file, 'utf8');
  for (const invalid of [
    { plannedDate: '' }, { plannedStartTime: '' }, { plannedEndTime: '' },
    { plannedStartTime: '24:00' }, { plannedEndTime: '11:60' },
    { plannedEndTime: '09:30' }, { plannedEndTime: '08:00' },
  ]) {
    await assert.rejects(data.mutate({ type: 'update', id: task.id, ...fields, ...invalid }));
  }
  assert.equal(await fs.readFile(data.file, 'utf8'), before);
  const [moved] = await data.mutate({ type: 'schedule', id: task.id, plannedDate: '2026-12-22' });
  assert.deepEqual(moved, { ...task, plannedDate: '2026-12-22' });
  const [dateOnly] = await data.mutate({ type: 'update', id: task.id, ...fields, plannedStartTime: '', plannedEndTime: '' });
  assert.equal(dateOnly.plannedDate, fields.plannedDate);
  assert.equal(dateOnly.plannedStartTime, undefined);
  assert.equal(dateOnly.plannedEndTime, undefined);
  await data.mutate({ type: 'replaceAll', tasks: [moved] });
  const [unplanned] = await data.mutate({ type: 'schedule', id: task.id, plannedDate: '' });
  assert.equal(unplanned.plannedDate, '');
  assert.equal(unplanned.plannedStartTime, undefined);
  assert.equal(unplanned.plannedEndTime, undefined);
  // Restoring a deletion and undoing a change retain the task's own time range.
  await data.mutate({ type: 'delete', id: task.id });
  await data.mutate({ type: 'restore', task: moved });
  assert.deepEqual(await new TaskStore(path.dirname(data.file)).read(), [moved]);
});
