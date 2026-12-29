// Storage-independent countdown ("special day") validation and commands.
// Windows currently keeps its JSON adapter; Android uses this core inside the
// SQLite snapshot transaction.
const { validateDate, validateDateCalendar } = require('./task-store.cjs');
const { validateColor } = require('../categories.cjs');

function fields(input) {
  if (!input || typeof input !== 'object') throw new Error('特殊日数据格式有误。');
  const title = typeof input.title === 'string' ? input.title.trim() : '';
  const date = validateDate(input.date);
  if (!title || title.length > 200) throw new Error('请输入 1–200 个字的名称。');
  if (!date || date < '1900-01-01') throw new Error('请选择有效的日期。');
  const dateCalendar = validateDateCalendar(input.dateCalendar, date);
  if (!['countdown', 'countup'].includes(input.kind)) throw new Error('请选择记录类型。');
  if (!['none', 'yearly'].includes(input.repeat) || (input.kind === 'countup' && input.repeat !== 'none')) {
    throw new Error('重复周期无效。');
  }
  const leadDays = input.leadDays ?? null;
  if (leadDays !== null && (!Number.isSafeInteger(leadDays) || leadDays < 0 || input.kind !== 'countdown')) {
    throw new Error('提前显示天数必须为非负整数。');
  }
  if (typeof input.pinned !== 'boolean') throw new Error('置顶标记格式有误。');
  const notes = input.notes ?? '';
  if (typeof notes !== 'string' || notes.length > 3000) throw new Error('备注最多 3000 个字。');
  return {
    title, date, ...(dateCalendar ? { dateCalendar } : {}),
    kind: input.kind, repeat: input.repeat, leadDays, pinned: input.pinned,
    color: input.color == null ? null : validateColor(input.color),
    notes: notes.trim(),
  };
}

function validateItem(item) {
  if (!item || typeof item.id !== 'string' || !item.id ||
      typeof item.createdAt !== 'string' || !Number.isFinite(Date.parse(item.createdAt))) {
    throw new Error('特殊日数据格式有误。');
  }
  return { id: item.id, ...fields(item), createdAt: item.createdAt };
}

function validateItems(items) {
  if (!Array.isArray(items) || items.length > 10000) throw new Error('特殊日数据格式有误。');
  const result = items.map(validateItem);
  if (new Set(result.map(item => item.id)).size !== result.length) throw new Error('特殊日编号重复。');
  return result;
}

function applyCommand(current, command, randomUUID = () => globalThis.crypto.randomUUID(), now = () => new Date().toISOString()) {
  const items = structuredClone(validateItems(current || []));
  if (!command || typeof command.type !== 'string') throw new Error('无效的操作。');
  if (command.type === 'create') {
    items.push({ id: randomUUID(), ...fields(command), createdAt: now() });
  } else if (command.type === 'restore') {
    const item = validateItem(command.item);
    if (!items.some(entry => entry.id === item.id)) {
      items.splice(Math.max(0, Math.min(items.length, command.index || 0)), 0, item);
    }
  } else if (command.type === 'replaceAll') {
    items.splice(0, items.length, ...validateItems(command.items));
  } else {
    const index = items.findIndex(item => item.id === command.id);
    if (index < 0) throw new Error('特殊日已不存在。');
    if (command.type === 'delete') items.splice(index, 1);
    else if (command.type === 'pin') items[index].pinned = !items[index].pinned;
    else if (command.type === 'update') {
      const value = fields(command);
      const updated = { ...items[index], ...value };
      if (!value.dateCalendar && (command.dateCalendar !== undefined || items[index].date !== updated.date)) {
        delete updated.dateCalendar;
      }
      items[index] = updated;
    } else throw new Error('无效的操作。');
  }
  return validateItems(items);
}

module.exports = { fields, validateItem, validateItems, applyCommand };
