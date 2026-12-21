// Windows file adapter. Business rules are shared with Android.
const { createFileRuntime } = require('./file-runtime.cjs');
const { EventStore: SharedEventStore } = require('./core/event-store.cjs');
class EventStore extends SharedEventStore {
  constructor(directory) {
    const runtime = createFileRuntime(directory, 'events.json');
    super(runtime);
    this.file = runtime.file;
  }
}
module.exports = { EventStore };
