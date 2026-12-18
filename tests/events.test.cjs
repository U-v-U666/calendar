const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { EventStore } = require('../app/event-store.cjs');
const { TaskStore } = require('../app/store.cjs');

async function store() {
  const root = path.join(__dirname, '..', '.test-data');
  await fs.mkdir(root, { recursive: true });
  return new EventStore(await fs.mkdtemp(path.join(root, 'events-')));
}
const meeting = { type: 'create', title: ' 项目讨论 ', date: '2026-12-18', allDay: false, startTime: '14:00', endTime: '15:00', location: ' 会议室 A ', notes: '带上草稿\n确认范围' };

test('events persist with optional details and never change existing tasks', async () => {
  const data = await store();
  const tasks = new TaskStore(path.dirname(data.file));
  await tasks.mutate({ type: 'create', title: '原有任务' });
  const before = await fs.readFile(tasks.file, 'utf8');
  const [event] = await data.mutate(meeting);
  assert.equal(event.title, '项目讨论');
  assert.equal(event.location, '会议室 A');
  assert.equal(event.notes, meeting.notes);
  assert.equal(event.startTime, '14:00');
  assert.deepEqual(await new EventStore(path.dirname(data.file)).read(), [event]);
  assert.equal(await fs.readFile(tasks.file, 'utf8'), before);
});

test('all-day events omit times; editing, moving dates, deletion, and undo survive reload', async () => {
  const data = await store();
  let [event] = await data.mutate({ type: 'create', title: '家庭聚会', date: '2026-12-18', allDay: true, startTime: '09:00', endTime: '10:00' });
  assert.equal(event.startTime, null);
  assert.equal(event.endTime, null);
  assert.equal(event.notes, '');
  const id = event.id;
  [event] = await data.mutate({ ...meeting, type: 'update', id, date: '2027-01-01' });
  assert.equal(event.id, id);
  assert.equal(event.date, '2027-01-01');
  assert.equal(event.allDay, false);
  assert.equal(event.endTime, '15:00');
  assert.deepEqual(await data.mutate({ type: 'delete', id }), []);
  await data.mutate({ type: 'restore', event });
  await data.mutate({ type: 'restore', event });
  assert.deepEqual(await new EventStore(path.dirname(data.file)).read(), [event]);
});

test('invalid dates, time ranges, and field types preserve saved data and queue recovers', async () => {
  const data = await store();
  await data.mutate(meeting);
  const before = await fs.readFile(data.file, 'utf8');
  for (const invalid of [
    { title: ' ' }, { title: 'x'.repeat(201) }, { date: '2026-02-29' },
    { date: '1899-12-31' }, { date: '' }, { startTime: '24:00' },
    { endTime: '14:00' }, { endTime: '13:00' }, { startTime: ['14:00'] },
    { allDay: 'true' }, { important: 'true' }, { important: null }, { location: [] }, { notes: 'x'.repeat(3001) },
  ]) await assert.rejects(data.mutate({ ...meeting, ...invalid }));
  assert.equal(await fs.readFile(data.file, 'utf8'), before);
  await Promise.all(Array.from({ length: 8 }, (_, i) => data.mutate({ ...meeting, title: `并发日程 ${i}` })));
  assert.equal((await new EventStore(path.dirname(data.file)).read()).length, 9);
});

test('corrupt event files are preserved and recover after the file is repaired', async () => {
  const data = await store();
  await fs.writeFile(data.file, '{broken');
  await assert.rejects(data.read(), /原文件已保留/);
  await assert.rejects(data.mutate(meeting), /原文件已保留/);
  assert.equal(await fs.readFile(data.file, 'utf8'), '{broken');
  await fs.writeFile(data.file, JSON.stringify({ version: 1, events: [] }));
  assert.deepEqual(await data.read(), []);
  const events = await data.mutate(meeting);
  events[0].allDay = true;
  await fs.writeFile(data.file, JSON.stringify({ version: 1, events }));
  await assert.rejects(new EventStore(path.dirname(data.file)).read(), /原文件已保留/);
});

test('failed event saves keep both memory and the previous file intact', async () => {
  const data = await store();
  await data.mutate(meeting);
  const before = await data.read();
  const saved = await fs.readFile(data.file, 'utf8');
  await fs.mkdir(`${data.file}.tmp`);
  await assert.rejects(data.mutate({ ...meeting, title: '保存失败' }), /已有数据已保留/);
  assert.deepEqual(await data.read(), before);
  assert.equal(await fs.readFile(data.file, 'utf8'), saved);
});

test('legacy events default to normal priority and importance survives edits and undo', async () => {
  const data = await store();
  const legacy = await data.mutate(meeting);
  delete legacy[0].important;
  const original = JSON.stringify({ version: 1, events: legacy });
  await fs.writeFile(data.file, original);
  const reopened = new EventStore(path.dirname(data.file));
  assert.equal((await reopened.read())[0].important, false);
  assert.equal(await fs.readFile(data.file, 'utf8'), original);
  const [important] = await reopened.mutate({ ...meeting, type: 'update', id: legacy[0].id, important: true });
  assert.equal(important.important, true);
  await reopened.mutate({ type: 'delete', id: important.id });
  await reopened.mutate({ type: 'restore', event: important });
  assert.equal((await new EventStore(path.dirname(data.file)).read())[0].important, true);
  await reopened.mutate({ ...meeting, type: 'update', id: important.id, important: false });
  assert.equal((await new EventStore(path.dirname(data.file)).read())[0].important, false);
});
