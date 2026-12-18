const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { TaskStore } = require('../app/store.cjs');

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
