const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { MobileRepository } = require('../mobile/repository.cjs');
const { TaskStore } = require('../app/store.cjs');
const { EventStore } = require('../app/event-store.cjs');
const { createBackup, parseBackupFiles } = require('../app/core/backup.cjs');

function memoryStorage() {
  let state = { data: null, revision: 0 };
  return {
    fail: false,
    async read() { return structuredClone(state); },
    async commit({ data, expectedRevision }) {
      if (this.fail) throw new Error('磁盘已满');
      if (expectedRevision !== state.revision) throw new Error('数据已变化');
      state = { data, revision: state.revision + 1 };
      return { revision: state.revision };
    },
  };
}
const file = value => [{ text: JSON.stringify(value) }];
const meeting = { type: 'create', title: '课题讨论', date: '2026-12-21', allDay: false, startTime: '09:00', endTime: '10:00', location: '会议室', notes: '离线记录' };

test('mobile edits, completion, concurrent creation and deletion persist after reopening', async () => {
  const storage = memoryStorage();
  const repo = new MobileRepository(storage);
  await Promise.all(Array.from({ length: 8 }, (_, i) => repo.mutate('tasks', { type: 'create', title: `任务 ${i}` })));
  let state = await repo.mutate('events', meeting);
  const event = state.events.events[0];
  const task = state.tasks.tasks[0];
  await repo.mutate('tasks', { type: 'update', id: task.id, title: '已修改任务', dueDate: '2026-12-22', plannedDate: '2026-12-21', plannedStartTime: '11:00', plannedEndTime: '12:00', important: true });
  await repo.mutate('tasks', { type: 'toggle', id: task.id });
  await repo.mutate('events', { ...meeting, type: 'update', id: event.id, title: '已修改日程', allDay: true });
  state = await new MobileRepository(storage).read();
  assert.equal(state.tasks.tasks.length, 8);
  assert.equal(state.tasks.tasks[0].title, '已修改任务');
  assert.equal(state.tasks.tasks[0].completed, true);
  assert.equal(state.tasks.tasks[0].plannedStartTime, '11:00');
  assert.equal(state.events.events[0].allDay, true);
  assert.equal(state.events.events[0].startTime, null);
  await repo.mutate('events', { type: 'delete', id: event.id });
  await repo.mutate('events', { type: 'restore', event });
  assert.equal((await new MobileRepository(storage).read()).events.events[0].title, meeting.title);
});

test('task notes persist on mobile, survive edits and unrelated mutations, and travel through backups', async () => {
  const storage = memoryStorage();
  const repo = new MobileRepository(storage);
  let state = await repo.mutate('tasks', { type: 'create', title: '手机备注任务', notes: '  离线记录\n第二行  ' });
  const task = state.tasks.tasks[0];
  assert.equal(task.notes, '离线记录\n第二行');
  await repo.mutate('tasks', { type: 'update', id: task.id, title: task.title, dueDate: '2026-12-22', plannedDate: '2026-12-21', notes: '修改后的备注' });
  await repo.mutate('tasks', { type: 'star', id: task.id });
  state = await new MobileRepository(storage).read();
  assert.equal(state.tasks.tasks[0].notes, '修改后的备注');
  const backup = await repo.exportBackup();
  assert.equal(backup.tasks.tasks[0].notes, '修改后的备注');
  const target = new MobileRepository(memoryStorage());
  await target.prepareImport(file(backup));
  const imported = await target.importBackup();
  assert.equal(imported.tasks.tasks[0].notes, '修改后的备注');
  await repo.mutate('tasks', { type: 'update', id: task.id, title: task.title, notes: '' });
  state = await new MobileRepository(storage).read();
  assert.equal(state.tasks.tasks[0].notes, '');
});

test('real Windows JSON and combined backups import without changing the source or duplicating records', async () => {
  const directory = await fs.mkdtemp(path.join(__dirname, '..', '.test-data', 'backup-'));
  const tasks = new TaskStore(directory);
  const events = new EventStore(directory);
  await tasks.mutate({ type: 'create', title: '电脑待办', categoryId: 'task-study', plannedDate: '2026-12-22', dueDate: '2026-12-23', notes: '电脑端备注\n第二行' });
  await events.mutate({ ...meeting, categoryId: 'course', important: true });
  const texts = await Promise.all(['tasks', 'events'].map(async name => ({ text: await fs.readFile(path.join(directory, `${name}.json`), 'utf8') })));
  const before = structuredClone(texts);
  const repo = new MobileRepository(memoryStorage());
  assert.deepEqual(await repo.prepareImport(texts), { tasks: 1, events: 1, skippedTasks: 0, skippedEvents: 0 });
  assert.equal((await repo.read()).tasks.tasks.length, 0, 'Preview never saves.');
  const state = await repo.importBackup();
  assert.equal(state.events.events[0].categoryId, 'course');
  assert.equal(state.tasks.tasks[0].plannedDate, '2026-12-22');
  assert.equal(state.tasks.tasks[0].notes, '电脑端备注\n第二行');
  await repo.mutate('tasks', { type: 'update', id: state.tasks.tasks[0].id, title: '手机修改', dueDate: '', notes: state.tasks.tasks[0].notes });
  const backup = await createBackup({ tasks: JSON.parse(texts[0].text), events: JSON.parse(texts[1].text) });
  assert.deepEqual(await repo.prepareImport(file(backup)), { tasks: 0, events: 0, skippedTasks: 1, skippedEvents: 1 });
  await repo.importBackup();
  assert.equal((await repo.read()).tasks.tasks[0].title, '手机修改');
  assert.deepEqual(texts, before);
  assert.equal(await fs.readFile(tasks.file, 'utf8'), texts[0].text);
});

test('import is atomic on invalid data, stale preview, and storage failure', async () => {
  const storage = memoryStorage();
  const repo = new MobileRepository(storage);
  await repo.mutate('tasks', { type: 'create', title: '保留' });
  const source = new MobileRepository(memoryStorage());
  await source.mutate('events', meeting);
  const backup = await source.exportBackup();
  const before = await storage.read();
  const broken = structuredClone(backup);
  broken.events.events[0].endTime = '08:00';
  await assert.rejects(repo.prepareImport(file(broken)));
  assert.deepEqual(await storage.read(), before);
  await repo.prepareImport(file(backup));
  storage.fail = true;
  await assert.rejects(repo.importBackup(), /磁盘已满/);
  assert.deepEqual(await storage.read(), before);
  assert.equal((await repo.read()).events.events.length, 0);
  storage.fail = false;
  await repo.importBackup();
  await repo.prepareImport(file(backup));
  await repo.mutate('tasks', { type: 'create', title: '预览后新增' });
  await assert.rejects(repo.importBackup(), /重新选择/);
});

test('invalid, duplicate, future-version and inconsistent records never enter the database', async () => {
  const repo = new MobileRepository(memoryStorage());
  await repo.mutate('tasks', { type: 'create', title: '有效任务' });
  const backup = await repo.exportBackup();
  const bad = structuredClone(backup);
  bad.tasks.tasks.push(bad.tasks.tasks[0]);
  await assert.rejects(repo.prepareImport(file(bad)));
  await assert.rejects(repo.prepareImport([{ text: '{bad' }]));
  await assert.rejects(repo.prepareImport(file({ ...backup, version: 99 })));
  await assert.rejects(parseBackupFiles([file(backup)[0], file(backup)[0]]), /重复/);
  const inconsistent = structuredClone(backup);
  inconsistent.tasks.tasks[0].completed = true;
  await assert.rejects(repo.prepareImport(file(inconsistent)));
  const noCategories = structuredClone(backup);
  noCategories.events.categories = [];
  await assert.rejects(repo.prepareImport(file(noCategories)));
  assert.equal((await repo.read()).tasks.tasks.length, 1);
});

test('category ID and name collisions preserve both sides and imports stay idempotent', async () => {
  const repo = new MobileRepository(memoryStorage());
  const source = new MobileRepository(memoryStorage());
  await repo.mutate('events', { ...meeting, categoryId: 'personal' });
  await source.mutate('events', { type: 'saveCategory', id: 'personal', name: '个人', color: '#123456' });
  await source.mutate('events', { ...meeting, title: '来源分类', categoryId: 'personal' });
  await source.mutate('tasks', { type: 'saveCategory', id: 'task-study', name: '读书', color: '#123456' });
  await source.mutate('tasks', { type: 'create', title: '读书计划', categoryId: 'task-study' });
  const backup = await source.exportBackup();
  await repo.prepareImport(file(backup));
  const state = await repo.importBackup();
  const importedEvent = state.events.events.find(item => item.title === '来源分类');
  assert.notEqual(importedEvent.categoryId, 'personal');
  assert.equal(state.events.categories.find(item => item.id === importedEvent.categoryId).color, '#123456');
  assert.equal(state.events.categories.find(item => item.id === 'personal').color, '#39999d');
  const categoryCount = state.events.categories.length;
  await repo.prepareImport(file(backup));
  assert.equal((await repo.importBackup()).events.categories.length, categoryCount);
});

test('single raw document keeps the other domain, supports legacy fields and BOM', async () => {
  const repo = new MobileRepository(memoryStorage());
  await repo.mutate('events', meeting);
  const source = new MobileRepository(memoryStorage());
  const state = await source.mutate('tasks', { type: 'create', title: '旧任务' });
  delete state.tasks.tasks[0].categoryId;
  delete state.tasks.tasks[0].plannedDate;
  delete state.tasks.tasks[0].notes;
  delete state.tasks.categories;
  await repo.prepareImport([{ text: '\uFEFF' + JSON.stringify(state.tasks) }]);
  const merged = await repo.importBackup();
  assert.equal(merged.events.events.length, 1);
  assert.equal(merged.tasks.tasks[0].categoryId, '');
  assert.equal(merged.tasks.tasks[0].plannedDate, '');
  assert.equal(merged.tasks.tasks[0].notes, '');
});

test('corrupt or future mobile data is preserved and concurrent instances cannot overwrite newer data', async () => {
  for (const data of ['{broken', '{"format":"calender-mobile","version":9}']) {
    let writes = 0;
    const repo = new MobileRepository({ read: async () => ({ data, revision: 1 }), commit: async () => { writes++; } });
    await assert.rejects(repo.read());
    await assert.rejects(repo.mutate('tasks', { type: 'create', title: '不能覆盖' }));
    assert.equal(writes, 0);
  }
  const storage = memoryStorage();
  const first = new MobileRepository(storage);
  const second = new MobileRepository(storage);
  await Promise.all([first.read(), second.read()]);
  await first.mutate('tasks', { type: 'create', title: '最新记录' });
  await assert.rejects(second.mutate('tasks', { type: 'create', title: '过期写入' }));
  assert.equal((await new MobileRepository(storage).read()).tasks.tasks[0].title, '最新记录');
});
