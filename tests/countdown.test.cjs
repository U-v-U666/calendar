const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { CountdownStore } = require('../app/countdown-store.cjs');
const countdown = require('../app/countdown.js');

const item = (date, fields = {}) => ({ title: '重要日期', date, kind: 'countdown', repeat: 'none', pinned: false, color: null, notes: '', createdAt: '2026-01-01T00:00:00Z', ...fields });

test('countdowns use civil dates and count up', () => {
  assert.equal(countdown.daysBetween('2026-03-08', '2026-03-09'), 1);
  assert.equal(countdown.describe(item('2026-12-20'), '2026-12-19').label, '还有 1 天');
  assert.equal(countdown.describe(item('2026-12-19'), '2026-12-19').label, '当天');
  assert.equal(countdown.describe(item('2026-12-18'), '2026-12-19'), null);
  assert.equal(countdown.describe(item('2026-12-18', { kind: 'countup' }), '2026-12-19').label, '已 1 天');
});

test('changing the reference date updates the remaining or elapsed days', () => {
  const end = item('2026-12-31');
  assert.equal(countdown.describe(end, '2026-12-20').days, 11);
  assert.equal(countdown.describe(end, '2026-12-24').days, 7);
  assert.equal(countdown.describe(end, '2026-12-31').days, 0);
  assert.equal(countdown.describe(end, '2027-01-01'), null);
  assert.equal(countdown.describe(item('2026-12-01', { kind: 'countup' }), '2026-12-24').days, -23);
});

test('one-time countdowns become hidden after the target even when pinned', () => {
  const end = item('2026-12-31', { pinned: true });
  assert.equal(countdown.describe(end, '2026-12-31').label, '当天');
  assert.deepEqual(countdown.ordered([end], '2027-01-01'), []);
  assert.equal(countdown.describe(end, '2026-12-30').days, 1);
  assert.equal(countdown.forDate([end], '2026-12-31').length, 1);
  const yearly = item('2026-12-31', { repeat: 'yearly' });
  assert.equal(countdown.describe(yearly, '2027-01-01').date, '2027-12-31');
});

test('countdowns appear only within their configured lead days', () => {
  const end = item('2026-12-31', { leadDays: 7, pinned: true });
  assert.deepEqual(countdown.ordered([end], '2026-12-23'), []);
  assert.equal(countdown.describe(end, '2026-12-24').days, 7);
  assert.equal(countdown.describe(end, '2026-12-30').days, 1);
  assert.equal(countdown.describe(end, '2026-12-31').label, '当天');
  assert.equal(countdown.describe(end, '2027-01-01'), null);
  assert.equal(countdown.describe({ ...end, leadDays: 0 }, '2026-12-30'), null);
  assert.equal(countdown.describe({ ...end, leadDays: 0 }, '2026-12-31').days, 0);
  assert.equal(countdown.describe({ ...end, leadDays: null }, '2026-12-20').days, 11);
  const yearly = { ...end, repeat: 'yearly' };
  assert.equal(countdown.describe(yearly, '2027-12-23'), null);
  assert.equal(countdown.describe(yearly, '2027-12-24').date, '2027-12-31');
  assert.equal(countdown.describe(yearly, '2027-12-24').days, 7);
});

test('countups are hidden before their start date even when pinned', () => {
  const start = item('2026-12-20', { kind: 'countup', pinned: true });
  const end = item('2026-12-31');
  assert.equal(countdown.describe(start, '2026-12-19'), null);
  assert.deepEqual(countdown.ordered([start], '2026-12-19'), []);
  assert.deepEqual(countdown.ordered([start, end], '2026-12-19').map(record => record.item), [end]);
  assert.equal(countdown.describe(start, '2026-12-20').days, 0);
  assert.equal(countdown.describe(start, '2026-12-30').label, '已 10 天');
  assert.deepEqual(countdown.ordered([start, end], '2026-12-30').map(record => record.item), [start, end]);
});

test('yearly anniversaries roll over after their date and mark leap day in non-leap years', () => {
  const annual = item('2024-02-29', { repeat: 'yearly' });
  assert.equal(countdown.occurrence(annual, '2027-02-28'), '2027-02-28');
  assert.equal(countdown.occurrence(annual, '2027-03-01'), '2028-02-29');
  assert.equal(countdown.forDate([annual], '2027-02-28').length, 1);
  assert.equal(countdown.forDate([annual], '2028-02-28').length, 0);
  assert.equal(countdown.forDate([annual], '2023-02-28').length, 0);
});

test('lunar anniversaries repeat by lunar month and day and use their lead days', () => {
  const annual = item('2026-02-17', { repeat: 'yearly', dateCalendar: 'lunar', leadDays: 7 });
  assert.equal(countdown.occurrence(annual, '2026-02-18'), '2027-02-06');
  assert.equal(countdown.describe(annual, '2027-01-29'), null);
  assert.equal(countdown.describe(annual, '2027-01-30').days, 7);
  assert.equal(countdown.forDate([annual], '2027-02-06').length, 1);
  assert.equal(countdown.forDate([annual], '2027-02-17').length, 0);
  const leap = item('2025-07-25', { repeat: 'yearly', dateCalendar: 'lunar' });
  const lunar = require('../app/lunar.js');
  const next = lunar.getSolar({ year: 2026, month: 6, day: 1 });
  assert.equal(countdown.occurrence(leap, '2025-07-26'), next);
  assert.equal(countdown.forDate([leap], next).length, 1);
  assert.equal(countdown.describe(annual, '2101-01-01'), null);
});

test('pinned dates stay first and future dates sort before countups', () => {
  const today = '2026-12-19';
  const items = [item('2026-12-15'), item('2027-01-01'), item('2026-12-20'), item('2026-12-18', { kind: 'countup' }), item('2027-03-01', { pinned: true })];
  assert.deepEqual(countdown.ordered(items, today).map(record => record.date), ['2027-03-01', '2026-12-20', '2027-01-01', '2026-12-18']);
});

test('countdown store persists creation, edit, pin, removal and restore independently', async () => {
  const root = path.join(__dirname, '..', '.test-data');
  await fs.mkdir(root, { recursive: true });
  const directory = await fs.mkdtemp(path.join(root, 'countdown-'));
  const store = new CountdownStore(directory);
  const [created] = await store.mutate({ type: 'create', ...item('2026-12-20') });
  assert.equal(created.leadDays, null);
  const [edited] = await store.mutate({ type: 'update', ...created, date: '2027-01-01', color: '#ab1234', notes: '备注', leadDays: 7 });
  assert.equal(edited.leadDays, 7);
  const [pinned] = await store.mutate({ type: 'pin', id: edited.id });
  assert.equal(pinned.pinned, true);
  assert.deepEqual(await new CountdownStore(directory).read(), [pinned]);
  await assert.rejects(store.mutate({ type: 'update', ...pinned, date: '2027-02-29' }));
  await assert.rejects(store.mutate({ type: 'update', ...pinned, leadDays: -1 }));
  await assert.rejects(store.mutate({ type: 'update', ...pinned, leadDays: 1.5 }));
  await assert.rejects(store.mutate({ type: 'update', ...pinned, kind: 'countup' }));
  assert.deepEqual(await store.read(), [pinned]);
  await store.mutate({ type: 'delete', id: pinned.id });
  assert.deepEqual(await store.read(), []);
  await store.mutate({ type: 'restore', item: pinned, index: 0 });
  assert.deepEqual(await new CountdownStore(directory).read(), [pinned]);
});

test('legacy countdowns without lead days keep unrestricted visibility', async () => {
  const root = path.join(__dirname, '..', '.test-data');
  await fs.mkdir(root, { recursive: true });
  const directory = await fs.mkdtemp(path.join(root, 'countdown-legacy-'));
  await fs.writeFile(path.join(directory, 'countdowns.json'), JSON.stringify({ version: 1, items: [{ id: 'legacy', ...item('2026-12-31') }] }));
  const [loaded] = await new CountdownStore(directory).read();
  assert.equal(loaded.leadDays, null);
  assert.equal(countdown.describe(loaded, '2026-01-01').days, 364);
});
