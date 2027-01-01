// Per-record multi-value registers. Causal versions, rather than device clocks,
// distinguish stale offline data from concurrent edits. Tombstones are retained.
const { validateTask, validateTaskCategories } = require('./task-store.cjs');
const { validateEvent } = require('./event-store.cjs');
const { validateItem } = require('./countdown-document.cjs');
const { validateCategories } = require('../categories.cjs');
const FORMAT = 'calender-webdav';
const MAX_SYNC_BYTES = 8 * 1024 * 1024;
const KINDS = ['tasks', 'events', 'countdowns', 'taskCategories', 'eventCategories'];
const clone = value => structuredClone(value);
function stable(value) {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stable(value[key])}`).join(',')}}`;
  return JSON.stringify(value);
}
function flatten(documents) {
  const lists = [documents.tasks.tasks, documents.events.events, documents.countdowns.items, documents.tasks.categories, documents.events.categories];
  return new Map(KINDS.flatMap((kind, index) => lists[index].map(value => [JSON.stringify([kind, value.id]), { kind, id: value.id, value }])));
}
function dominates(a, b) { return Object.entries(b).every(([key, value]) => (a[key] || 0) >= value); }
function collapse(versions) {
  const unique = new Map();
  for (const version of versions) {
    const key = stable(version.vector);
    if (unique.has(key) && stable(unique.get(key).value) !== stable(version.value)) throw new Error('同步文件中同一版本内容不一致，已停止合并。');
    unique.set(key, clone(version));
  }
  const all = [...unique.values()];
  return all.filter(a => !all.some(b => a !== b && dominates(b.vector, a.vector)))
    .sort((a, b) => stable(a.vector).localeCompare(stable(b.vector), 'en'));
}
function pick(versions) { return versions.find(version => version.value === null) || versions.at(-1); }
function seed(documents, deviceId) {
  return capture({ format: FORMAT, version: 1, deviceId, counter: 0, records: [], baseline: null }, documents);
}
function writeVersion(state, record, value) {
  const vector = {};
  for (const version of record.versions) for (const [key, count] of Object.entries(version.vector)) vector[key] = Math.max(vector[key] || 0, count);
  state.counter = Math.max(state.counter, vector[state.deviceId] || 0) + 1;
  vector[state.deviceId] = state.counter;
  record.versions = [{ vector, value: clone(value) }];
}
function capture(previous, documents) {
  const state = clone(previous);
  const before = state.baseline ? flatten(state.baseline) : new Map();
  const after = flatten(documents);
  const records = new Map(state.records.map(record => [JSON.stringify([record.kind, record.id]), record]));
  for (const key of new Set([...before.keys(), ...after.keys()])) {
    const old = before.get(key), next = after.get(key);
    if (stable(old?.value) === stable(next?.value)) continue;
    let record = records.get(key);
    if (!record) { record = { kind: next.kind, id: next.id, versions: [] }; records.set(key, record); }
    writeVersion(state, record, next?.value ?? null);
  }
  state.records = [...records.values()];
  state.baseline = clone({ tasks: documents.tasks, events: documents.events, countdowns: documents.countdowns });
  return state;
}
function merge(previous, remotes) {
  const state = clone(previous);
  const records = new Map(state.records.map(record => [JSON.stringify([record.kind, record.id]), record]));
  for (const remote of remotes) for (const incoming of remote.records) {
    const key = JSON.stringify([incoming.kind, incoming.id]);
    const current = records.get(key);
    if (current) current.versions = collapse([...current.versions, ...incoming.versions]);
    else records.set(key, clone(incoming));
    for (const version of incoming.versions) state.counter = Math.max(state.counter, version.vector[state.deviceId] || 0);
  }
  state.records = [...records.values()];
  state.baseline = materialize(state);
  return state;
}
function materialize(state) {
  const lists = Object.fromEntries(KINDS.map(kind => [kind, []]));
  for (const record of [...state.records].sort((a, b) => a.id.localeCompare(b.id, 'en'))) {
    const value = pick(record.versions).value;
    if (value !== null) lists[record.kind].push(clone(value));
  }
  // Concurrent category creation can produce duplicate names; keep both IDs.
  for (const kind of ['taskCategories', 'eventCategories']) {
    const names = new Set();
    for (const category of lists[kind]) {
      const original = category.name;
      let suffix = 1;
      while (names.has(category.name)) category.name = `${original.slice(0, 18)}·${++suffix}`;
      names.add(category.name);
    }
  }
  if (!lists.eventCategories.length) lists.eventCategories.push({ id: 'sync-uncategorized', name: '未分类日程', color: '#39999d' });
  for (const [kind, categories] of [['tasks', lists.taskCategories], ['events', lists.eventCategories]]) {
    const ids = new Set(categories.map(category => category.id));
    for (const value of lists[kind]) if (value.categoryId && !ids.has(value.categoryId)) {
      if (kind === 'tasks') value.categoryId = ''; else delete value.categoryId;
    }
  }
  lists.tasks.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return {
    tasks: { version: 1, tasks: lists.tasks, categories: lists.taskCategories },
    events: { version: 1, events: lists.events, categories: lists.eventCategories },
    countdowns: { version: 1, items: lists.countdowns },
  };
}
function conflicts(state) {
  return state.records.filter(record => new Set(record.versions.map(version => stable(version.value))).size > 1)
    .map(record => ({ kind: record.kind, id: record.id, versions: clone(record.versions) }));
}
function resolve(previous, kind, id, vector) {
  const state = clone(previous);
  const record = state.records.find(item => item.kind === kind && item.id === id);
  const version = record?.versions.find(item => stable(item.vector) === stable(vector));
  if (!version) throw new Error('冲突版本已变化，请刷新后重试。');
  writeVersion(state, record, version.value);
  state.baseline = materialize(state);
  return state;
}
function wire(state) {
  return { format: FORMAT, version: 1, deviceId: state.deviceId, records: [...state.records].sort((a, b) => stable([a.kind, a.id]).localeCompare(stable([b.kind, b.id]), 'en')) };
}
function parse(text) {
  if (typeof text !== 'string' || new TextEncoder().encode(text).length > MAX_SYNC_BYTES) throw new Error('同步文件超过 8 MB，已停止读取。');
  const value = JSON.parse(text);
  const validDevice = id => typeof id === 'string' && /^[a-zA-Z0-9-]{1,80}$/.test(id);
  if (value?.format !== FORMAT || value.version !== 1 || !validDevice(value.deviceId) || !Array.isArray(value.records) || value.records.length > 150000) throw new Error('同步文件格式或版本不受支持。');
  const keys = new Set();
  for (const record of value.records) {
    const key = stable([record.kind, record.id]);
    if (!KINDS.includes(record.kind) || typeof record.id !== 'string' || !record.id || record.id.length > 256 || keys.has(key) || !Array.isArray(record.versions) || !record.versions.length || record.versions.length > 64) throw new Error('同步记录格式无效。');
    keys.add(key);
    for (const version of record.versions) {
      if (!version.vector || typeof version.vector !== 'object' || Array.isArray(version.vector) || !Object.keys(version.vector).length || Object.keys(version.vector).length > 64 || Object.entries(version.vector).some(([id, n]) => !validDevice(id) || !Number.isSafeInteger(n) || n < 1)) throw new Error('同步版本无效。');
      if (version.value !== null) {
        let normalized;
        if (record.kind === 'tasks') normalized = validateTask(version.value);
        else if (record.kind === 'events') normalized = validateEvent(version.value);
        else if (record.kind === 'countdowns') normalized = validateItem(version.value);
        else normalized = (record.kind === 'taskCategories' ? validateTaskCategories : validateCategories)([version.value])[0];
        if (normalized.id !== record.id) throw new Error('同步记录编号不匹配。');
        version.value = normalized;
      }
    }
    record.versions = collapse(record.versions);
  }
  return value;
}
module.exports = { seed, capture, merge, materialize, conflicts, resolve, wire, parse, stable, MAX_SYNC_BYTES };
