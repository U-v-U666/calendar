const { createWorkingCopy } = require('./documents.cjs');
const { categoryId } = require('../calendar.js');

const MAX_BACKUP_BYTES = 24 * 1024 * 1024;
const FORMAT = 'calender-backup';

async function normalizeDocuments(documents) {
  if (documents.tasks && (!Array.isArray(documents.tasks.tasks) || documents.tasks.tasks.length > 10000)) {
    throw new Error('任务备份最多支持 10000 条记录。');
  }
  if (documents.events && (!Array.isArray(documents.events.events) || documents.events.events.length > 100000)) {
    throw new Error('日程备份最多支持 100000 条记录。');
  }
  return createWorkingCopy(documents).snapshot();
}

async function createBackup(documents) {
  const backup = { format: FORMAT, version: 1, exportedAt: new Date().toISOString(), ...await normalizeDocuments(documents) };
  if (new TextEncoder().encode(JSON.stringify(backup)).byteLength > MAX_BACKUP_BYTES) throw new Error('备份数据超过 24 MB，请先整理数据。');
  return backup;
}

// Accept the desktop's original tasks.json/events.json as well as a combined backup.
async function parseBackupFiles(files) {
  if (!Array.isArray(files) || !files.length || files.length > 2) throw new Error('请选择一份完整备份，或 tasks.json 和 events.json。');
  let bytes = 0;
  const documents = {};
  for (const file of files) {
    if (typeof file.text !== 'string') throw new Error('无法读取备份文件。');
    bytes += new TextEncoder().encode(file.text).byteLength;
    if (bytes > MAX_BACKUP_BYTES) throw new Error('备份文件总大小不能超过 24 MB。');
    let value;
    try { value = JSON.parse(file.text.replace(/^\uFEFF/, '')); }
    catch { throw new Error('备份不是有效的 JSON 文件，手机数据未改变。'); }
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('备份格式无效。');
    const incoming = {};
    if (value.format === FORMAT) {
      if (value.version !== 1 || !value.tasks || !value.events) throw new Error('不支持这个备份版本或备份内容不完整。');
      incoming.tasks = value.tasks;
      incoming.events = value.events;
    } else {
      if (value.format !== undefined || value.version !== 1) throw new Error('不支持这个备份格式或版本。');
      if (Array.isArray(value.tasks)) incoming.tasks = value;
      if (Array.isArray(value.events)) incoming.events = value;
      if (Object.keys(incoming).length !== 1) throw new Error('请选择 tasks.json、events.json 或 Calender 完整备份。');
    }
    for (const [key, document] of Object.entries(incoming)) {
      if (documents[key]) throw new Error('选择了重复的数据文件，请每种文件只选择一份。');
      documents[key] = document;
    }
  }
  const normalized = await normalizeDocuments(documents);
  return Object.fromEntries(Object.keys(documents).map(key => [key, normalized[key]]));
}

function mergeDocument(current, incoming, key, randomUUID) {
  if (!incoming) return { document: structuredClone(current), added: 0, skipped: 0 };
  const ids = new Set(current[key].map(item => item.id));
  const additions = incoming[key].filter(item => !ids.has(item.id));
  const categories = structuredClone(current.categories);
  const mapping = new Map();
  const remap = id => {
    if (!id) return '';
    if (mapping.has(id)) return mapping.get(id);
    const category = incoming.categories.find(item => item.id === id);
    if (!category) throw new Error('备份中的分类不存在。');
    let match = categories.find(item => item.name === category.name && item.color === category.color);
    if (!match) {
      let name = category.name;
      let index = 1;
      while (categories.some(item => item.name === name)) {
        const suffix = `（导入${index++}）`;
        name = category.name.slice(0, 24 - suffix.length) + suffix;
      }
      match = { ...category, name, id: categories.some(item => item.id === id) ? randomUUID() : id };
      categories.push(match);
    }
    mapping.set(id, match.id);
    return match.id;
  };
  const records = additions.map(item => ({ ...item, categoryId: remap(key === 'events' ? categoryId(item, incoming.categories) : item.categoryId) }));
  return {
    document: { version: 1, [key]: [...current[key], ...records], categories },
    added: records.length, skipped: incoming[key].length - records.length,
  };
}

async function planImport(current, incoming, randomUUID = () => globalThis.crypto.randomUUID()) {
  const normalized = await normalizeDocuments(incoming);
  const tasks = mergeDocument(current.tasks, incoming.tasks ? normalized.tasks : null, 'tasks', randomUUID);
  const events = mergeDocument(current.events, incoming.events ? normalized.events : null, 'events', randomUUID);
  const documents = await normalizeDocuments({ tasks: tasks.document, events: events.document });
  return {
    documents,
    counts: { tasks: tasks.added, events: events.added, skippedTasks: tasks.skipped, skippedEvents: events.skipped },
  };
}

module.exports = { FORMAT, MAX_BACKUP_BYTES, normalizeDocuments, createBackup, parseBackupFiles, planImport };
