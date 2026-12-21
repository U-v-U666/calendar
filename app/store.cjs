// Windows file adapter. Business rules are shared with Android.
const { createFileRuntime } = require('./file-runtime.cjs');
const core = require('./core/task-store.cjs');
class TaskStore extends core.TaskStore {
  constructor(directory) {
    const runtime = createFileRuntime(directory, 'tasks.json');
    super(runtime);
    this.file = runtime.file;
  }
}
module.exports = { ...core, TaskStore };
