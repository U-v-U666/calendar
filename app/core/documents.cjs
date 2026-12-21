const { TaskStore } = require('./task-store.cjs');
const { EventStore } = require('./event-store.cjs');

// A private working copy: callers publish it only after persistent storage succeeds.
function createWorkingCopy(documents = {}, randomUUID = () => globalThis.crypto.randomUUID()) {
  const data = structuredClone(documents);
  const runtime = name => ({
    randomUUID,
    revision: JSON.stringify,
    read: async () => {
      if (data[name] === undefined) throw Object.assign(new Error('Missing document'), { code: 'ENOENT' });
      return JSON.stringify(data[name]);
    },
    write: async value => { data[name] = structuredClone(value); },
  });
  const tasks = new TaskStore(runtime('tasks'));
  const events = new EventStore(runtime('events'));
  return {
    tasks, events,
    async snapshot() {
      const [taskItems, eventItems] = await Promise.all([tasks.read(), events.read()]);
      return {
        tasks: { version: 1, tasks: taskItems, categories: structuredClone(tasks.categories) },
        events: { version: 1, events: eventItems, categories: structuredClone(events.categories) },
      };
    },
  };
}

module.exports = { createWorkingCopy };
