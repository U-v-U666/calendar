const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');

// Windows file scanners can briefly hold the destination after a write.
// Retry replacement without deleting or truncating the previous good file.
async function replaceFile(source, destination) {
  const waits = [25, 50, 100, 200, 400, 800];
  for (let attempt = 0; ; attempt++) {
    try { return await fs.rename(source, destination); }
    catch (error) {
      if (!['EPERM', 'EACCES', 'EBUSY'].includes(error.code) || attempt >= waits.length) throw error;
      await delay(waits[attempt]);
    }
  }
}

function validateTitle(value) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > 200) {
    throw new Error('请输入 1–200 个字的任务名称。');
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

function validateTask(task) {
  if (!task || typeof task.id !== 'string' || !task.id ||
      typeof task.completed !== 'boolean' || typeof task.important !== 'boolean' ||
      typeof task.createdAt !== 'string' || !Number.isFinite(Date.parse(task.createdAt)) ||
      task.completed !== (task.completedAt !== null) ||
      (task.completedAt !== null && (typeof task.completedAt !== 'string' || !Number.isFinite(Date.parse(task.completedAt))))) {
    throw new Error('任务数据格式有误。');
  }
  return {
    id: task.id,
    title: validateTitle(task.title),
    dueDate: validateDate(task.dueDate),
    important: task.important,
    completed: task.completed,
    createdAt: task.createdAt,
    completedAt: task.completedAt,
  };
}

class TaskStore {
  constructor(directory) {
    this.file = path.join(directory, 'tasks.json');
    this.queue = Promise.resolve();
  }

  async load() {
    if (this.tasks) return this.tasks;
    let data;
    try {
      data = JSON.parse(await fs.readFile(this.file, 'utf8'));
    } catch (error) {
      if (error.code === 'ENOENT') return (this.tasks = []);
      throw new Error('无法读取任务文件。请检查 data/tasks.json，原文件已保留。');
    }
    try {
      if (data.version !== 1 || !Array.isArray(data.tasks)) throw new Error();
      const tasks = data.tasks.map(validateTask);
      if (new Set(tasks.map(task => task.id)).size !== tasks.length) throw new Error();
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
      if (command.type === 'create') {
        tasks.unshift({
          id: randomUUID(), title: validateTitle(command.title),
          dueDate: validateDate(command.dueDate), important: command.important === true,
          completed: false, createdAt: new Date().toISOString(), completedAt: null,
        });
      } else if (command.type === 'restore') {
        const restored = validateTask(command.task);
        if (!tasks.some(task => task.id === restored.id)) {
          tasks.splice(Math.max(0, Math.min(tasks.length, command.index || 0)), 0, restored);
        }
      } else {
        const index = tasks.findIndex(task => task.id === command.id);
        if (index < 0) throw new Error('这条任务已不存在。');
        const task = tasks[index];
        switch (command.type) {
          case 'toggle':
            task.completed = !task.completed;
            task.completedAt = task.completed ? new Date().toISOString() : null;
            break;
          case 'star': task.important = !task.important; break;
          case 'update':
            task.title = validateTitle(command.title);
            task.dueDate = validateDate(command.dueDate);
            task.important = command.important === true;
            break;
          case 'delete': tasks.splice(index, 1); break;
          default: throw new Error('无效的操作。');
        }
      }
      await fs.mkdir(path.dirname(this.file), { recursive: true });
      const temporary = `${this.file}.tmp`;
      try {
        await fs.writeFile(temporary, JSON.stringify({ version: 1, tasks }, null, 2), { encoding: 'utf8', flush: true });
        await replaceFile(temporary, this.file);
      } catch (error) {
        throw new Error('保存失败，请确认应用文件夹可写后重试。已有任务已保留。', { cause: error });
      }
      this.tasks = tasks;
      return structuredClone(tasks);
    });
    this.queue = operation.catch(() => {});
    return operation;
  }
}

module.exports = { TaskStore, validateDate };
