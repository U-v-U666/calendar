const { validateCategories, saveCategory } = require('../categories.cjs');
const { getLunar } = require('../lunar.js');

const defaultCategories = [
  { id: 'task-study', name: '学习', color: '#5387c4' },
  { id: 'task-work', name: '工作', color: '#9271c2' },
  { id: 'task-life', name: '生活', color: '#519c72' },
];

function validateCategoryId(value) {
  if (value == null) return '';
  if (typeof value !== 'string' || value.length > 64) throw new Error('待办分类编号无效。');
  return value;
}

function checkTaskCategories(tasks, categories) {
  const ids = new Set(categories.map(item => item.id));
  if (tasks.some(task => task.categoryId && !ids.has(task.categoryId))) throw new Error('待办分类不存在。');
}

function validateTaskCategories(items) {
  const categories = validateCategories(items, true);
  if (categories.some(item => item.name === '未分类')) throw new Error('“未分类”为系统分类，请使用其他名称。');
  if (categories.some(item => item.id.length > 64)) throw new Error('分类编号无效。');
  return categories;
}

function validateTitle(value) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > 200) {
    throw new Error('请输入 1–200 个字的任务名称。');
  }
  return value.trim();
}

function validateNotes(value) {
  if (value == null) return '';
  if (typeof value !== 'string' || value.trim().length > 3000) {
    throw new Error('备注最多 3000 个字。');
  }
  return value.trim();
}

function validateDate(value) {
  if (value === '' || value == null) return '';
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new Error('请选择有效的日期。');
  }
  const date = new Date(`${value}T12:00:00Z`);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
    throw new Error('请选择有效的日期。');
  }
  return value;
}

function validateDateCalendar(value, date) {
  if (value == null || value === 'solar') return undefined;
  if (value !== 'lunar') throw new Error('日期历法无效。');
  if (!date) return undefined;
  if (!getLunar(date)) throw new Error('农历日期须在公历 1900–2100 年范围内。');
  return value;
}

function validatePlannedDate(value) {
  const date = validateDate(value);
  if (date && date < '1900-01-01') throw new Error('请选择有效的计划日期。');
  return date;
}

function setTaskDate(task, key, value, calendar) {
  const date = key === 'plannedDate' ? validatePlannedDate(value) : validateDate(value);
  const calendarKey = key === 'plannedDate' ? 'plannedCalendar' : 'dueCalendar';
  const mode = validateDateCalendar(calendar === undefined && task[key] === date ? task[calendarKey] : calendar, date);
  task[key] = date;
  if (mode) task[calendarKey] = mode;
  else delete task[calendarKey];
}

function setTaskTimes(task, input) {
  if (!task.plannedDate) {
    if (input.plannedStartTime || input.plannedEndTime) throw new Error('填写时间段前，请先选择计划日期。');
    delete task.plannedStartTime;
    delete task.plannedEndTime;
    return;
  }
  const start = input.plannedStartTime === undefined ? task.plannedStartTime || '' : input.plannedStartTime;
  const end = input.plannedEndTime === undefined ? task.plannedEndTime || '' : input.plannedEndTime;
  if (start === '' && end === '') {
    delete task.plannedStartTime;
    delete task.plannedEndTime;
    return;
  }
  const validTime = value => typeof value === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
  if (!validTime(start) || !validTime(end)) throw new Error('请填写有效的计划开始和结束时间（HH:mm）。');
  if (end <= start) throw new Error('计划结束时间必须晚于开始时间。');
  task.plannedStartTime = start;
  task.plannedEndTime = end;
}

function validateTask(task) {
  if (!task || typeof task.id !== 'string' || !task.id ||
      typeof task.completed !== 'boolean' || typeof task.important !== 'boolean' ||
      typeof task.createdAt !== 'string' || !Number.isFinite(Date.parse(task.createdAt)) ||
      task.completed !== (task.completedAt !== null) ||
      (task.completedAt !== null && (typeof task.completedAt !== 'string' || !Number.isFinite(Date.parse(task.completedAt))))) {
    throw new Error('任务数据格式有误。');
  }
  const result = {
    id: task.id,
    title: validateTitle(task.title),
    notes: validateNotes(task.notes),
    categoryId: validateCategoryId(task.categoryId),
    important: task.important,
    completed: task.completed,
    createdAt: task.createdAt,
    completedAt: task.completedAt,
  };
  setTaskDate(result, 'dueDate', task.dueDate, task.dueCalendar);
  setTaskDate(result, 'plannedDate', task.plannedDate, task.plannedCalendar);
  setTaskTimes(result, task);
  return result;
}

class TaskStore {
  constructor(runtime) {
    this.runtime = runtime;
    this.categories = structuredClone(defaultCategories);
    this.queue = Promise.resolve();
  }

  async load() {
    if (this.tasks) return this.tasks;
    let data;
    try {
      data = JSON.parse(await this.runtime.read());
    } catch (error) {
      if (error.code === 'ENOENT') return (this.tasks = []);
      throw new Error('无法读取任务文件。请检查 data/tasks.json，原文件已保留。');
    }
    try {
      if (data.version !== 1 || !Array.isArray(data.tasks)) throw new Error();
      const tasks = data.tasks.map(validateTask);
      const categories = validateTaskCategories(data.categories === undefined ? defaultCategories : data.categories);
      checkTaskCategories(tasks, categories);
      if (new Set(tasks.map(task => task.id)).size !== tasks.length) throw new Error();
      this.categories = categories;
      this.tasks = tasks;
      return this.tasks;
    } catch {
      throw new Error('任务文件格式有误，原文件已保留。请检查后重新打开应用。');
    }
  }

  async read() {
    await this.queue;
    return structuredClone(await this.load());
  }

  mutate(command) {
    const operation = this.queue.then(async () => {
      const tasks = structuredClone(await this.load());
      if (!command || typeof command.type !== 'string') throw new Error('无效的操作。');
      let categories = this.categories;
      if (command.type === 'saveCategory') {
        categories = validateTaskCategories(saveCategory(categories, command, true, this.runtime.randomUUID));
      } else if (command.type === 'deleteCategory') {
        categories = categories.filter(item => item.id !== command.id);
        if (categories.length === this.categories.length) throw new Error('待办分类不存在。');
        const targetId = validateCategoryId(command.targetId);
        if (targetId && !categories.some(item => item.id === targetId)) throw new Error('请选择其他待办分类。');
        for (const task of tasks) if (task.categoryId === command.id) task.categoryId = targetId;
      } else if (command.type === 'create') {
        const task = {
          id: this.runtime.randomUUID(), title: validateTitle(command.title), notes: validateNotes(command.notes),
          categoryId: validateCategoryId(command.categoryId), important: command.important === true,
          completed: false, createdAt: new Date().toISOString(), completedAt: null,
        };
        setTaskDate(task, 'dueDate', command.dueDate, command.dueCalendar);
        setTaskDate(task, 'plannedDate', command.plannedDate, command.plannedCalendar);
        setTaskTimes(task, command);
        tasks.unshift(task);
      } else if (command.type === 'restore') {
        const restored = validateTask(command.task);
        if (!categories.some(item => item.id === restored.categoryId)) restored.categoryId = '';
        if (!tasks.some(task => task.id === restored.id)) {
          tasks.splice(Math.max(0, Math.min(tasks.length, command.index || 0)), 0, restored);
        }
      } else if (command.type === 'replaceAll') {
        if (!Array.isArray(command.tasks) || command.tasks.length > 10000) throw new Error('无效的操作。');
        const restored = command.tasks.map(validateTask);
        if (new Set(restored.map(task => task.id)).size !== restored.length) throw new Error('任务数据格式有误。');
        if (command.categories !== undefined) categories = validateTaskCategories(command.categories);
        tasks.splice(0, tasks.length, ...restored);
      } else {
        const index = tasks.findIndex(task => task.id === command.id);
        if (index < 0) throw new Error('这条任务已不存在。');
        const task = tasks[index];
        switch (command.type) {
          case 'toggle': {
            const completing = !task.completed;
            if (completing && command.plannedDate !== undefined) {
              setTaskDate(task, 'plannedDate', command.plannedDate, command.plannedCalendar);
              setTaskTimes(task, command);
            }
            task.completed = completing;
            task.completedAt = completing ? new Date().toISOString() : null;
            break;
          }
          case 'star': task.important = !task.important; break;
          case 'schedule':
            setTaskDate(task, 'plannedDate', command.plannedDate, command.plannedCalendar);
            setTaskTimes(task, command);
            break;
          case 'update':
            task.title = validateTitle(command.title);
            task.notes = validateNotes(command.notes);
            setTaskDate(task, 'dueDate', command.dueDate, command.dueCalendar);
            if (command.plannedDate !== undefined) setTaskDate(task, 'plannedDate', command.plannedDate, command.plannedCalendar);
            setTaskTimes(task, command);
            if (command.categoryId !== undefined) task.categoryId = validateCategoryId(command.categoryId);
            task.important = command.important === true;
            break;
          case 'delete': tasks.splice(index, 1); break;
          default: throw new Error('无效的操作。');
        }
      }
      checkTaskCategories(tasks, categories);
      await this.runtime.write( { version: 1, tasks, categories });
      this.tasks = tasks;
      this.categories = categories;
      return structuredClone(tasks);
    });
    this.queue = operation.catch(() => {});
    return operation;
  }
}

module.exports = { TaskStore, validateTask, validateTaskCategories, validateDate, validateDateCalendar };
