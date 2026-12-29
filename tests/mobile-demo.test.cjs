const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createMobileDemoBackup } = require('../mobile/src/demo-data.cjs');
const { MobileRepository } = require('../mobile/repository.cjs');
const dates = require('../app/calendar.js');
const entries = require('../app/calendar-entries.js');

function memoryStorage() {
  let snapshot = { data: null, revision: 0 };
  return {
    fail: false,
    async read() { return structuredClone(snapshot); },
    async commit({ data, expectedRevision }) {
      if (this.fail) throw new Error('测试保存失败');
      assert.equal(expectedRevision, snapshot.revision);
      snapshot = { data, revision: snapshot.revision + 1 };
      return { revision: snapshot.revision };
    },
  };
}
const fixture = { now: new Date('2026-12-31T03:00:00Z'), anchorDate: '2026-12-31' };
const files = backup => [{ text: JSON.stringify(backup) }];

test('mobile demo creates a valid complete backup across year boundaries and covers the visible states', async () => {
  const backup = await createMobileDemoBackup(fixture);
  const repo = new MobileRepository(memoryStorage());
  const counts = await repo.prepareImport(files(backup));
  assert.deepEqual([counts.events, counts.tasks, counts.countdowns], [16, 10, 3]);
  const data = await repo.importBackup();
  const all = [...data.events.events, ...data.tasks.tasks, ...data.countdowns.items];
  assert.ok(all.every(item => item.title.startsWith('【演示】')));
  assert.equal(new Set(all.map(item => item.id)).size, all.length);
  assert.ok(data.events.events.some(item => item.date.startsWith('2027-')));
  assert.ok(data.events.events.some(item => item.allDay));
  assert.ok(data.events.events.some(item => item.origin?.kind === 'nju' && item.notes.includes('虚构')));
  assert.ok(data.tasks.tasks.some(item => !item.completed && item.dueDate < fixture.anchorDate && item.dueDate));
  assert.ok(data.tasks.tasks.some(item => !item.dueDate));
  assert.ok(data.tasks.tasks.some(item => item.completed));
  assert.ok(data.tasks.tasks.every(item => !item.completed || item.createdAt <= item.completedAt));
  const index = entries.buildCalendarEntries({
    events: data.events.events, tasks: data.tasks.tasks,
    eventCategories: data.events.categories, taskCategories: data.tasks.categories,
  });
  const today = index.byDate.get(fixture.anchorDate);
  assert.ok(today.some(item => item.entryType === 'task'));
  for (const slotCount of [4, 8]) {
    const kinds = new Set(dates.daySlots(today, { slotCount }).map(slot => slot.kind));
    for (const kind of ['course', 'important', 'personal']) assert.ok(kinds.has(kind), `${slotCount} slots include ${kind}`);
  }
});

test('loading the same demo keeps existing records, user edits and stable IDs', async () => {
  const storage = memoryStorage();
  const repo = new MobileRepository(storage);
  await repo.mutate('tasks', { type: 'create', title: '我的真实任务', dueDate: '2026-12-31', notes: '保留我的修改' });
  await repo.mutate('events', { type: 'create', title: '我的真实日程', date: '2026-12-31', allDay: true });
  await repo.mutate('countdowns', { type: 'create', title: '我的真实特殊日', date: '2027-01-01', kind: 'countdown', repeat: 'none', pinned: false });
  const own = await repo.read();
  const backup = await createMobileDemoBackup(fixture);
  await repo.prepareImport(files(backup));
  let data = await repo.importBackup();
  for (const [document, list] of [['tasks', 'tasks'], ['events', 'events'], ['countdowns', 'items']]) {
    const item = own[document][list][0];
    assert.deepEqual(data[document][list].find(value => value.id === item.id), item);
  }
  const event = data.events.events.find(item => item.title === '【演示】项目评审');
  await repo.mutate('events', { ...event, type: 'update', title: '【演示】项目评审（我已修改）', notes: '自己的备注' });
  const before = await storage.read();
  const later = await createMobileDemoBackup({ ...fixture, now: new Date('2026-12-31T04:00:00Z') });
  const counts = await repo.prepareImport(files(later));
  assert.deepEqual([counts.events, counts.tasks, counts.countdowns], [0, 0, 0]);
  assert.deepEqual([counts.skippedEvents, counts.skippedTasks, counts.skippedCountdowns], [16, 10, 3]);
  repo.cancelImport();
  assert.deepEqual(await storage.read(), before, 'a duplicate preview does not write anything');
  data = await new MobileRepository(storage).read();
  assert.equal(data.events.events.find(item => item.id === event.id).notes, '自己的备注');
  assert.equal(data.events.events.length, 17);
});

test('demo import failure preserves the previous snapshot and can be retried', async () => {
  const storage = memoryStorage();
  const repo = new MobileRepository(storage);
  await repo.mutate('tasks', { type: 'create', title: '已有任务' });
  const before = await storage.read();
  const backup = await createMobileDemoBackup(fixture);
  await repo.prepareImport(files(backup));
  storage.fail = true;
  await assert.rejects(repo.importBackup(), /测试保存失败/);
  assert.deepEqual(await storage.read(), before);
  assert.equal((await repo.read()).tasks.tasks.length, 1);
  assert.equal((await repo.read()).events.events.length, 0);
  storage.fail = false;
  await repo.prepareImport(files(backup));
  assert.equal((await repo.importBackup()).events.events.length, 16);
});

test('demo rejects invalid anchors before producing any backup', async () => {
  for (const anchorDate of ['bad', '2026-02-30', '1900-01-01', '9999-12-31']) {
    await assert.rejects(createMobileDemoBackup({ ...fixture, anchorDate }), /演示日期/);
  }
});
