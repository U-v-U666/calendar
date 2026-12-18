const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { DEFAULT_PERIODS, rowsOf, parseSemesters, convertCourses } = require('../app/nju-courses.cjs');
const { EventStore } = require('../app/event-store.cjs');
const { NjuImporter } = require('../app/nju-importer.cjs');

const term = '2026-2027-1';
const semesterStart = '2026-08-24';
const course = { KCM: '高等数学', JXBMC: '高等数学 A 班', SKJS: '教师甲', KSJC: '1', JSJC: '2', SKXQ: '2', SKZC: '10101', JASMC: '仙Ⅰ-106', XXXQDM_DISPLAY: '仙林校区' };
function convert(rows = [course], semesterId = term) { return convertCourses({ rows, semesterId, startDate: semesterStart }); }
async function makeStore() {
  const root = path.join(__dirname, '..', '.test-data');
  await fs.mkdir(root, { recursive: true });
  return new EventStore(await fs.mkdtemp(path.join(root, 'nju-')));
}
async function importBatch(store, events, semesterId = term, replace = true) {
  const preview = await store.previewCourses(events, semesterId, replace);
  return store.importCourses(events, semesterId, replace, preview.revision);
}

test('semester responses include history, current selection, and school start dates', () => {
  const result = parseSemesters(
    { datas: { dqxnxq: { rows: [{ DM: term, MC: '2026-2027学年 第1学期' }] } } },
    { datas: { cxjcs: { rows: [{ XN: '2025-2026', XQ: '2', XQKSRQ: '2026-02-23 00:00:00' }, { XN: '2026-2027', XQ: '1', XQKSRQ: `${semesterStart} 00:00:00` }] } } },
  );
  assert.equal(result.currentId, term);
  assert.equal(result.semesters[0].startDate, semesterStart);
  assert.equal(result.semesters.length, 2);
  assert.throws(() => rowsOf({ code: '401' }, 'dqxnxq'), /已登录/);
});

test('week bitmaps expand exact teaching weeks into local calendar dates and lesson times', () => {
  const result = convert();
  assert.equal(result.courseCount, 1);
  assert.deepEqual(result.events.map(event => event.date), ['2026-08-25', '2026-09-08', '2026-09-22']);
  assert.ok(result.events.every(event => event.startTime === '08:00' && event.endTime === '09:50' && event.allDay === false));
  assert.equal(result.events[0].location, '仙林校区 · 仙Ⅰ-106');
  assert.match(result.events[0].notes, /教师甲/);
  assert.equal(result.events[0].origin.semesterId, term);
  assert.equal(new Set(result.events.map(event => event.origin.key)).size, 3);
});

test('parser reports unscheduled or unknown arrangements without inventing dates or all-day events', () => {
  const result = convert([{ ...course, KSJC: '0', JSJC: '0' }, { ...course, SKZC: '1-16' }, { ...course, SKXQ: '9' }]);
  assert.equal(result.events.length, 0);
  assert.equal(result.warnings.length, 3);
  assert.throws(() => convertCourses({ rows: [course], semesterId: term, startDate: '2026-08-25' }), /必须是周一/);
  assert.throws(() => convertCourses({ rows: [course], semesterId: term, startDate: semesterStart, periods: [['10:00', '09:00']] }), /时间有误/);
});

test('identical source rows deduplicate while conflicting classroom rows stop preview', () => {
  assert.equal(convert([course, course]).events.length, 3);
  assert.throws(() => convert([course, { ...course, JASMC: '另一间教室' }]), /不同安排/);
  const adjusted = convertCourses({ rows: [course], semesterId: term, startDate: '2026-08-31', periods: DEFAULT_PERIODS }).events;
  assert.equal(adjusted[0].origin.key, convert().events[0].origin.key);
  assert.equal(adjusted[0].date, '2026-09-01');
});

test('preview never writes, repeated import is idempotent, and origin survives reload', async () => {
  const store = await makeStore();
  const batch = convert().events;
  const preview = await store.previewCourses(batch, term, true);
  assert.equal(preview.counts.added, 3);
  await assert.rejects(fs.access(store.file));
  await store.importCourses(batch, term, true, preview.revision);
  const reopened = new EventStore(path.dirname(store.file));
  const second = await reopened.previewCourses(batch, term, true);
  assert.deepEqual(second.counts, { added: 0, updated: 0, removed: 0, unchanged: 3 });
  const result = await reopened.importCourses(batch, term, true, second.revision);
  assert.equal(result.undoToken, null);
  assert.equal(result.events.length, 3);
});

test('course updates preserve importance, hand-edited notes, and manually created events', async () => {
  const store = await makeStore();
  await store.mutate({ type: 'create', title: '自己的安排', date: '2026-08-25', allDay: true });
  await importBatch(store, convert().events);
  const first = (await store.read()).find(event => event.origin);
  await store.mutate({ ...first, type: 'update', categoryId: 'sport', color: '#396633', important: true, notes: '自己记下的内容' });
  const changed = convert([{ ...course, JASMC: '新教室', SKJS: '教师乙' }]).events;
  const result = await importBatch(store, changed);
  assert.equal(result.counts.updated, 3);
  const updated = result.events.find(event => event.id === first.id);
  assert.equal(updated.important, true);
  assert.equal(updated.categoryId, 'sport');
  assert.equal(updated.color, '#396633');
  assert.equal(updated.notes, '自己记下的内容');
  assert.match(updated.location, /新教室/);
  assert.match(updated.origin.sourceNotes, /教师乙/);
  assert.equal(result.events.filter(event => !event.origin).length, 1);
  const undone = await store.undoCourseImport(result.undoToken);
  assert.equal(undone.events.find(event => event.id === first.id).location, first.location);
});

test('semester replacement affects only the selected imported source and undo preserves later edits', async () => {
  const store = await makeStore();
  const batch = convert().events;
  await importBatch(store, batch);
  await importBatch(store, convert([course], '2026-2027-2').events, '2026-2027-2');
  const result = await importBatch(store, batch.slice(0, 1));
  assert.equal(result.counts.removed, 2);
  assert.equal(result.events.filter(event => event.origin.semesterId === '2026-2027-2').length, 3);
  await store.mutate({ type: 'create', title: '导入后新建的安排', date: '2026-08-25', allDay: true });
  const undone = await store.undoCourseImport(result.undoToken);
  assert.equal(undone.events.length, 7);
  assert.ok(undone.events.some(event => event.title === '导入后新建的安排'));
});

test('undo keeps an imported occurrence that the user edited after importing', async () => {
  const store = await makeStore();
  const imported = await importBatch(store, convert().events);
  const event = imported.events[0];
  await store.mutate({ ...event, type: 'update', title: '自己改过的课程' });
  const result = await store.undoCourseImport(imported.undoToken);
  assert.equal(result.kept, 1);
  assert.equal(result.events.length, 1);
  assert.equal(result.events[0].title, '自己改过的课程');
});

test('stale previews and failed writes do not partially import a semester', async () => {
  const store = await makeStore();
  const batch = convert().events;
  const old = await store.previewCourses(batch, term, true);
  await store.mutate({ type: 'create', title: '预览后添加', date: '2026-08-25', allDay: true });
  await assert.rejects(store.importCourses(batch, term, true, old.revision), /日程已变化/);
  const preview = await store.previewCourses(batch, term, true);
  const before = await fs.readFile(store.file, 'utf8');
  await fs.mkdir(`${store.file}.tmp`);
  await assert.rejects(store.importCourses(batch, term, true, preview.revision), /已有数据已保留/);
  assert.equal((await store.read()).length, 1);
  assert.equal(await fs.readFile(store.file, 'utf8'), before);
  await fs.rmdir(`${store.file}.tmp`);
  await store.importCourses(batch, term, true, preview.revision);
  assert.equal((await store.read()).length, 4);
});

test('incomplete or changing paginated responses never generate a replacement preview', async () => {
  const eventStore = await makeStore();
  const importer = new NjuImporter({ eventStore, session: { fromPartition: () => ({ setPermissionRequestHandler() {} }) }, notify() {} });
  importer.state.semesters = [{ id: term }];
  const options = { semesterId: term, startDate: semesterStart, replace: true };
  for (const pages of [
    [{ totalSize: 1, rows: [] }],
    [{ totalSize: 1, pageNumber: 2, rows: [course] }],
    [{ totalSize: 2, pageNumber: 1, rows: [course] }, { totalSize: 3, pageNumber: 2, rows: [course] }],
    [{ totalSize: 0, rows: [course] }],
  ]) {
    let index = 0;
    importer.request = async () => ({ datas: { cxxszhxqkb: pages[index++] } });
    await assert.rejects(importer.makePreview(options), /未修改/);
    assert.equal(importer.preview, null);
    await assert.rejects(fs.access(eventStore.file));
  }
});
