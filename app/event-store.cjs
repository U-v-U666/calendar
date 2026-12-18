const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID, createHash } = require('node:crypto');
const { validateDate } = require('./store.cjs');
const { writeJson } = require('./storage.cjs');
const { categoryId } = require('./calendar.js');

const defaults = [
  { id: 'personal', name: '个人', color: '#39999d' },
  { id: 'course', name: '课程', color: '#5387c4' },
  { id: 'work', name: '工作', color: '#9271c2' },
  { id: 'sport', name: '运动', color: '#519c72' },
  { id: 'activity', name: '活动', color: '#d78141' },
];

function color(value) {
  if (typeof value !== 'string' || !/^#[0-9a-f]{6}$/i.test(value)) throw new Error('请选择有效的颜色。');
  return value.toLowerCase();
}

function validateCategories(items) {
  const ids = new Set(), names = new Set();
  const categories = items.map(item => {
    const name = text(item.name, 24, '种类名称', true);
    if (typeof item.id !== 'string' || !item.id || ids.has(item.id)) throw new Error('种类编号无效。');
    if (names.has(name)) throw new Error('已有同名种类，请换一个名称。');
    ids.add(item.id);
    names.add(name);
    return { id: item.id, name, color: color(item.color) };
  });
  if (!ids.size) throw new Error('至少保留一个种类。');
  return categories;
}

function text(value, maximum, label, required = false) {
  if (value == null && !required) return '';
  if (typeof value !== 'string' || value.trim().length > maximum || (required && !value.trim())) {
    throw new Error(required ? `请输入 1–${maximum} 个字的${label}。` : `${label}最多 ${maximum} 个字。`);
  }
  return value.trim();
}

function fields(input) {
  const date = validateDate(input.date);
  if (!date || date < '1900-01-01' || date > '9999-12-31') throw new Error('请选择 1900–9999 年之间的日期。');
  if (typeof input.allDay !== 'boolean') throw new Error('请选择是否为全天日程。');
  if (input.important !== undefined && typeof input.important !== 'boolean') throw new Error('重要标记格式有误。');
  let startTime = null, endTime = null;
  if (!input.allDay) {
    const timePattern = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
    if (typeof input.startTime !== 'string' || typeof input.endTime !== 'string' ||
        !timePattern.test(input.startTime) || !timePattern.test(input.endTime)) throw new Error('请填写有效的开始和结束时间。');
    if (input.endTime <= input.startTime) throw new Error('结束时间必须晚于开始时间。');
    startTime = input.startTime;
    endTime = input.endTime;
  }
  return {
    title: text(input.title, 200, '活动名称', true), date,
    ...(input.categoryId !== undefined ? { categoryId: text(input.categoryId, 64, '种类编号', true) } : {}),
    ...(input.color !== undefined ? { color: input.color === null ? null : color(input.color) } : {}),
    location: text(input.location, 300, '地点'), notes: text(input.notes, 3000, '备注'),
    allDay: input.allDay, startTime, endTime, important: input.important === true,
  };
}

function validateEvent(event) {
  if (!event || typeof event.id !== 'string' || !event.id ||
      typeof event.createdAt !== 'string' || !Number.isFinite(Date.parse(event.createdAt)) ||
      typeof event.updatedAt !== 'string' || !Number.isFinite(Date.parse(event.updatedAt)) ||
      (event.allDay && (event.startTime !== null || event.endTime !== null))) {
    throw new Error('日程数据格式有误。');
  }
  const origin = event.origin === undefined ? undefined : validateOrigin(event.origin);
  return { id: event.id, ...fields(event), ...(origin ? { origin } : {}), createdAt: event.createdAt, updatedAt: event.updatedAt };
}

function validateOrigin(origin) {
  if (!origin || origin.kind !== 'nju' || typeof origin.semesterId !== 'string' || !/^\d{4}-\d{4}-[123]$/.test(origin.semesterId) ||
      typeof origin.key !== 'string' || !/^[a-f0-9]{64}$/.test(origin.key) || typeof origin.courseKey !== 'string' || !/^[a-f0-9]{64}$/.test(origin.courseKey) ||
      typeof origin.sourceNotes !== 'string' || origin.sourceNotes.length > 3000) throw new Error('课程来源标识有误。');
  return { kind: 'nju', semesterId: origin.semesterId, key: origin.key, courseKey: origin.courseKey, sourceNotes: origin.sourceNotes };
}

function revision(events) { return createHash('sha256').update(JSON.stringify(events)).digest('hex'); }

function coursePlan(current, incoming, semesterId, replace) {
  if (!/^\d{4}-\d{4}-[123]$/.test(semesterId) || !Array.isArray(incoming) || incoming.length > 10000) throw new Error('课程导入数据有误。');
  const existing = new Map();
  for (const event of current) if (event.origin?.kind === 'nju' && event.origin.semesterId === semesterId) {
    if (existing.has(event.origin.key)) throw new Error('已有课程来源标识重复，请先检查日程数据。');
    existing.set(event.origin.key, event);
  }
  const keys = new Set();
  const added = [], updated = [], removed = [];
  let unchanged = 0;
  const now = new Date().toISOString();
  const next = [...current];
  for (const item of incoming) {
    const origin = validateOrigin(item.origin);
    if (origin.semesterId !== semesterId || keys.has(origin.key)) throw new Error('课程导入数据存在重复或学期不匹配。');
    keys.add(origin.key);
    const value = fields(item);
    const before = existing.get(origin.key);
    if (before) {
      value.important = before.important;
      if (before.notes !== before.origin.sourceNotes) value.notes = before.notes;
      const after = { ...before, ...value, origin };
      if (JSON.stringify(after) === JSON.stringify(before)) { unchanged++; continue; }
      after.updatedAt = now;
      next[next.findIndex(event => event.id === before.id)] = after;
      updated.push({ before, after });
    } else {
      const after = { id: randomUUID(), ...value, origin, createdAt: now, updatedAt: now };
      next.push(after); added.push(after);
    }
  }
  if (replace) for (const [key, event] of existing) if (!keys.has(key)) removed.push(event);
  const removedIds = new Set(removed.map(event => event.id));
  return {
    events: next.filter(event => !removedIds.has(event.id)), added, updated, removed,
    counts: { added: added.length, updated: updated.length, removed: removed.length, unchanged },
  };
}

class EventStore {
  constructor(directory) {
    this.file = path.join(directory, 'events.json');
    this.categories = structuredClone(defaults);
    this.queue = Promise.resolve();
  }

  async load() {
    if (this.events) return this.events;
    let data;
    try { data = JSON.parse(await fs.readFile(this.file, 'utf8')); }
    catch (error) {
      if (error.code === 'ENOENT') return (this.events = []);
      throw new Error('无法读取日程文件。请检查 data/events.json，原文件已保留。');
    }
    try {
      if (data.version !== 1 || !Array.isArray(data.events)) throw new Error();
      const events = data.events.map(validateEvent);
      this.categories = validateCategories(data.categories === undefined ? defaults : data.categories);
      this.checkCategories(events, this.categories);
      if (new Set(events.map(event => event.id)).size !== events.length) throw new Error();
      return (this.events = events);
    } catch {
      throw new Error('日程文件格式有误，原文件已保留。请检查后重试。');
    }
  }

  async read() {
    await this.queue;
    return structuredClone(await this.load());
  }

  checkCategories(events, categories) {
    const ids = new Set(categories.map(item => item.id));
    if (events.some(event => event.categoryId && !ids.has(event.categoryId))) throw new Error('日程种类不存在。');
  }

  async save(events, categories = this.categories) {
    this.checkCategories(events, categories);
    await writeJson(this.file, { version: 1, events, categories });
    this.events = events;
    this.categories = categories;
  }

  async previewCourses(incoming, semesterId, replace) {
    await this.queue;
    const current = await this.load();
    return { counts: coursePlan(current, incoming, semesterId, replace).counts, revision: revision(current) };
  }

  importCourses(incoming, semesterId, replace, expectedRevision) {
    const operation = this.queue.then(async () => {
      const current = await this.load();
      if (revision(current) !== expectedRevision) throw new Error('日程已变化，请重新生成预览后导入。');
      const plan = coursePlan(current, incoming, semesterId, replace);
      if (!plan.added.length && !plan.updated.length && !plan.removed.length) return { events: structuredClone(current), counts: plan.counts, undoToken: null };
      await this.save(plan.events);
      const undoToken = randomUUID();
      this.courseUndo = { token: undoToken, added: plan.added, updated: plan.updated, removed: plan.removed };
      return { events: structuredClone(this.events), counts: plan.counts, undoToken };
    });
    this.queue = operation.catch(() => {});
    return operation;
  }

  undoCourseImport(token) {
    const operation = this.queue.then(async () => {
      if (!this.courseUndo || token !== this.courseUndo.token) throw new Error('本次导入已无法撤销。');
      const events = structuredClone(await this.load());
      let kept = 0;
      for (const after of this.courseUndo.added) {
        const index = events.findIndex(event => event.id === after.id);
        if (index < 0) continue;
        if (JSON.stringify(events[index]) === JSON.stringify(after)) events.splice(index, 1); else kept++;
      }
      for (const { before, after } of this.courseUndo.updated) {
        const index = events.findIndex(event => event.id === after.id);
        if (index >= 0 && JSON.stringify(events[index]) === JSON.stringify(after)) events[index] = before;
        else kept++;
      }
      for (const before of this.courseUndo.removed) if (!events.some(event => event.id === before.id)) events.push(before);
      for (const event of events) {
        if (event.categoryId && !this.categories.some(item => item.id === event.categoryId)) delete event.categoryId;
      }
      await this.save(events);
      this.courseUndo = null;
      return { events: structuredClone(events), kept };
    });
    this.queue = operation.catch(() => {});
    return operation;
  }

  mutate(command) {
    const operation = this.queue.then(async () => {
      const events = structuredClone(await this.load());
      if (!command || typeof command.type !== 'string') throw new Error('无效的操作。');
      let categories = this.categories;
      if (command.type === 'saveCategory') {
        const category = { id: command.id ?? randomUUID(), name: command.name, color: command.color };
        categories = [...categories];
        if (command.id == null) categories.push(category);
        else {
          const index = categories.findIndex(item => item.id === command.id);
          if (index < 0) throw new Error('种类不存在。');
          categories[index] = category;
        }
        categories = validateCategories(categories);
      } else if (command.type === 'deleteCategory') {
        categories = categories.filter(item => item.id !== command.id);
        if (categories.length === this.categories.length) throw new Error('种类不存在。');
        if (!categories.some(item => item.id === command.targetId)) throw new Error('请选择其他种类。');
        for (const event of events) {
          if (categoryId(event, this.categories) === command.id) event.categoryId = command.targetId;
        }
      } else if (command.type === 'create') {
        const now = new Date().toISOString();
        events.push({ id: randomUUID(), ...fields(command), createdAt: now, updatedAt: now });
      } else if (command.type === 'createMany') {
        if (!Array.isArray(command.events) || !command.events.length || command.events.length > 500) throw new Error('日程数据有误。');
        const now = new Date().toISOString();
        for (const input of command.events) events.push({ id: randomUUID(), ...fields(input), createdAt: now, updatedAt: now });
      } else if (command.type === 'restore') {
        const event = validateEvent(command.event);
        if (event.categoryId && !categories.some(item => item.id === event.categoryId)) delete event.categoryId;
        if (!events.some(item => item.id === event.id)) events.splice(Math.max(0, Math.min(events.length, command.index || 0)), 0, event);
      } else if (command.type === 'replaceAll') {
        if (!Array.isArray(command.events) || command.events.length > 100000 || !Array.isArray(command.categories)) throw new Error('无效的操作。');
        const restored = command.events.map(validateEvent);
        if (new Set(restored.map(event => event.id)).size !== restored.length) throw new Error('日程数据格式有误。');
        categories = validateCategories(command.categories);
        events.splice(0, events.length, ...restored);
      } else {
        const index = events.findIndex(event => event.id === command.id);
        if (index < 0) throw new Error('这条日程已不存在。');
        if (command.type === 'delete') events.splice(index, 1);
        else if (command.type === 'update') events[index] = { ...events[index], ...fields(command), updatedAt: new Date().toISOString() };
        else throw new Error('无效的操作。');
      }
      await this.save(events, categories);
      return structuredClone(events);
    });
    this.queue = operation.catch(() => {});
    return operation;
  }
}

module.exports = { EventStore };
