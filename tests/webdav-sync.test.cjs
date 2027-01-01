const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { MobileRepository } = require('../mobile/repository.cjs');
const { DesktopSyncRepository } = require('../app/desktop-sync.cjs');
const { TaskStore } = require('../app/store.cjs');
const { EventStore } = require('../app/event-store.cjs');
const { CountdownStore } = require('../app/countdown-store.cjs');
const { WebDavSync, listing, config } = require('../app/core/webdav-sync.cjs');
const model = require('../app/core/sync-model.cjs');
function storage() {
  let value = { data: null, revision: 0 };
  return { fail: false, async read() { return structuredClone(value); }, async commit({ data, expectedRevision }) {
    if (this.fail || value.revision !== expectedRevision) throw new Error('disk failure');
    value = { data, revision: value.revision + 1 }; return { revision: value.revision };
  } };
}
async function documents(repo) { const { tasks, events, countdowns } = await repo.read(); return { tasks, events, countdowns }; }
function remoteCloud() {
  const files = new Map(); let serial = 0;
  return { files, fail: 0, requests: 0, async request({ method, path, body, headers = {} }) {
    this.requests++;
    if (this.fail) return { status: this.fail, body: '' };
    if (method === 'MKCOL') return { status: 201, body: '' };
    if (method === 'PROPFIND') return { status: 207, body: `<d:multistatus xmlns:d="DAV:">${[...files].map(([name, file]) => `<d:response><d:href>/dav/${path}${name}</d:href><d:propstat><d:prop><d:getetag>&quot;${file.etag}&quot;</d:getetag></d:prop></d:propstat></d:response>`).join('')}</d:multistatus>` };
    const name = path.split('/').at(-1), file = files.get(name);
    if (method === 'GET') return file ? { status: 200, body: file.body, headers: { etag: `"${file.etag}"` } } : { status: 404 };
    if (headers['If-None-Match'] === '*' && file || headers['If-Match'] && headers['If-Match'] !== `"${file?.etag}"`) return { status: 412 };
    files.set(name, { body, etag: ++serial }); return { status: 201, headers: { etag: `"${serial}"` } };
  } };
}
function engine(repository, cloud, clock) {
  let saved = { username: 'test@example.com', folder: 'CalenderSync', enabled: true, hasPassword: true };
  const sync = new WebDavSync({ repository, request: input => cloud.request(input), now: () => clock.time,
    settings: { async load() { return saved; }, async save(value) { saved = { ...value, password: undefined, hasPassword: true }; return saved; } } });
  return sync;
}
async function cycle(sync, clock) { clock.time += 46000; const result = await sync.sync(); sync.stop(); assert.notEqual(result.phase, 'error', result.error); return result; }

test('Windows JSON and Android SQLite repository converge after concurrent changes, deletes and restarts', async t => {
  const dir = await fs.mkdtemp(path.join(__dirname, '..', '.test-data', 'webdav-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  let tasks = new TaskStore(dir), events = new EventStore(dir), countdowns = new CountdownStore(dir);
  let desktop = new DesktopSyncRepository(dir, tasks, events, countdowns);
  const disk = storage(); let mobile = new MobileRepository(disk);
  const cloud = remoteCloud(), clock = { time: 100000 };
  let a = engine(desktop, cloud, clock), b = engine(mobile, cloud, clock);
  await Promise.all([a.start(), b.start()]); a.stop(); b.stop();
  await desktop.local(() => tasks.mutate({ type: 'create', title: 'Windows 原有任务' }));
  await mobile.mutate('events', { type: 'create', title: '手机原有日程', date: '2027-01-03', allDay: true });
  await mobile.mutate('countdowns', { type: 'create', title: '纪念日', date: '2027-02-01', kind: 'countdown', repeat: 'none', pinned: false });
  await cycle(a, clock); await cycle(b, clock); await cycle(a, clock); await cycle(b, clock);
  assert.deepEqual(await desktop.snapshot(), await documents(mobile));
  const id = (await tasks.read())[0].id;
  await desktop.local(() => tasks.mutate({ type: 'update', id, title: '电脑离线修改' }));
  await mobile.mutate('tasks', { type: 'update', id, title: '手机离线修改' });
  await cycle(a, clock); await cycle(b, clock); const conflictState = await cycle(a, clock);
  assert.equal(conflictState.conflicts.length, 1);
  const conflict = conflictState.conflicts[0];
  assert.deepEqual(new Set(conflict.versions.map(v => v.value.title)), new Set(['电脑离线修改', '手机离线修改']));
  const choice = conflict.versions.find(v => v.value.title === '手机离线修改');
  await a.resolve({ kind: 'tasks', id, vector: choice.vector }); a.stop();
  await cycle(a, clock); await cycle(b, clock);
  assert.equal((await tasks.read())[0].title, '手机离线修改');
  assert.equal((await mobile.read()).tasks.tasks[0].title, '手机离线修改');
  await desktop.local(() => tasks.mutate({ type: 'delete', id }));
  await cycle(a, clock);
  // A stale device's existing state must not resurrect the deleted task.
  mobile = new MobileRepository(disk); b = engine(mobile, cloud, clock); await b.start(); b.stop();
  await cycle(b, clock); assert.equal((await mobile.read()).tasks.tasks.length, 0);
  tasks = new TaskStore(dir); events = new EventStore(dir); countdowns = new CountdownStore(dir);
  desktop = new DesktopSyncRepository(dir, tasks, events, countdowns);
  a = engine(desktop, cloud, clock); await a.start(); a.stop(); await cycle(a, clock);
  assert.deepEqual(await desktop.snapshot(), await documents(mobile));
  assert.equal(cloud.files.size, 2);
  assert.equal(cloud.requests < 80, true, `too many requests: ${cloud.requests}`);
  a.stop(); b.stop();
});

test('failed local commit leaves documents and replica intact; interrupted Windows multi-file write recovers', async t => {
  const disk = storage(), repo = new MobileRepository(disk);
  await repo.mutate('tasks', { type: 'create', title: '保留原数据' });
  const remote = new MobileRepository(storage()); await remote.mutate('tasks', { type: 'create', title: '新数据' });
  const incoming = (await remote.mergeSync([])).replica;
  const before = await repo.read(); disk.fail = true;
  await assert.rejects(repo.mergeSync([incoming])); assert.deepEqual(await repo.read(), before); disk.fail = false;
  await repo.mergeSync([incoming]); assert.equal((await repo.read()).tasks.tasks.length, 2);
  const dir = await fs.mkdtemp(path.join(__dirname, '..', '.test-data', 'webdav-journal-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const tasks = new TaskStore(dir), events = new EventStore(dir), countdowns = new CountdownStore(dir);
  const desktop = new DesktopSyncRepository(dir, tasks, events, countdowns);
  const original = events.mutate.bind(events); events.mutate = async () => { throw new Error('write failure'); };
  await assert.rejects(desktop.mergeSync([incoming]));
  events.mutate = original;
  const reopened = new DesktopSyncRepository(dir, new TaskStore(dir), new EventStore(dir), new CountdownStore(dir));
  await reopened.enqueue(() => {});
  assert.equal((await reopened.snapshot()).tasks.tasks[0].title, '新数据');
  assert.equal(JSON.parse(await fs.readFile(reopened.file, 'utf8')).pending, null);
});

test('network failure retries durable changes; 429 backs off; ETag checks do not reupload unchanged replicas', async () => {
  const repository = new MobileRepository(storage()), cloud = remoteCloud(), clock = { time: 100000 };
  const sync = engine(repository, cloud, clock); await sync.start(); sync.stop();
  await repository.mutate('tasks', { type: 'create', title: '等待联网' });
  cloud.fail = 503; clock.time += 46000;
  assert.equal((await sync.sync()).phase, 'error'); sync.stop();
  const calls = cloud.requests; clock.time += 46000; await sync.sync(); sync.stop(); assert.equal(cloud.requests, calls);
  cloud.fail = 0; clock.time += 1800000; await cycle(sync, clock);
  const only = [...cloud.files.values()][0].etag;
  await cycle(sync, clock); assert.equal([...cloud.files.values()][0].etag, only);
  const remote = model.parse([...cloud.files.values()][0].body);
  assert.equal(model.materialize(remote).tasks.tasks[0].title, '等待联网'); sync.stop();
});

test('malformed remote and invalid config fail closed; category deletion and same-name creations stay valid', async () => {
  assert.throws(() => config({ enabled: true, username: 'a', password: 'p', folder: '../x' }));
  assert.throws(() => config({ enabled: true, username: 'a', folder: 'x' }));
  assert.deepEqual(listing('<d:multistatus xmlns:d="DAV:"><d:response><d:href>https://evil.example/dav/x/a.json</d:href></d:response></d:multistatus>', 'x/'), []);
  const a = new MobileRepository(storage()), b = new MobileRepository(storage());
  await a.mutate('events', { type: 'create', title: '分类日程', date: '2027-01-01', allDay: true, categoryId: 'work' });
  await b.mergeSync([(await a.mergeSync([])).replica]);
  await a.mutate('events', { type: 'deleteCategory', id: 'work', targetId: 'personal' });
  const event = (await b.read()).events.events[0];
  await b.mutate('events', { type: 'update', ...event, title: '离线改动' });
  await a.mutate('tasks', { type: 'saveCategory', name: '新分类', color: '#123456' });
  await b.mutate('tasks', { type: 'saveCategory', name: '新分类', color: '#234567' });
  await b.mergeSync([(await a.mergeSync([])).replica]);
  await a.mergeSync([(await b.mergeSync([])).replica]);
  assert.deepEqual(await documents(a), await documents(b));
  assert.equal((await a.read()).tasks.categories.filter(c => c.name.startsWith('新分类')).length, 2);
  const valid = model.wire((await a.mergeSync([])).replica);
  valid.records[0].versions[0].vector = { a: -1 };
  assert.throws(() => model.parse(JSON.stringify(valid)));
});
