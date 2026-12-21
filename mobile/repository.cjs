const { createWorkingCopy } = require('../app/core/documents.cjs');
const { MAX_BACKUP_BYTES, normalizeDocuments, createBackup, parseBackupFiles, planImport } = require('../app/core/backup.cjs');

// All changes (including two-document imports) commit as one storage transaction.
class MobileRepository {
  constructor(storage) {
    this.storage = storage;
    this.queue = Promise.resolve();
  }

  async load() {
    if (this.documents) return;
    const saved = await this.storage.read();
    this.revision = saved.revision;
    if (saved.data === null) this.documents = await normalizeDocuments({});
    else {
      let value;
      try { value = JSON.parse(saved.data); }
      catch { throw new Error('手机数据无法读取，原数据已保留。请重试或从备份恢复。'); }
      if (value?.format !== 'calender-mobile' || value.version !== 1 || !value.tasks || !value.events) {
        throw new Error('手机数据版本不受支持，原数据已保留。');
      }
      this.documents = await normalizeDocuments(value);
    }
  }

  enqueue(action) {
    const operation = this.queue.then(async () => { await this.load(); return action(); });
    this.queue = operation.catch(() => {});
    return operation;
  }

  async commit(documents) {
    const data = JSON.stringify({ format: 'calender-mobile', version: 1, ...documents });
    if (new TextEncoder().encode(data).byteLength > MAX_BACKUP_BYTES) throw new Error('手机数据超过 24 MB，请先整理数据。');
    const saved = await this.storage.commit({ data, expectedRevision: this.revision });
    this.revision = saved.revision;
    this.documents = documents;
    return structuredClone(documents);
  }

  read() { return this.enqueue(() => structuredClone(this.documents)); }

  mutate(kind, command) {
    return this.enqueue(async () => {
      if (!['tasks', 'events'].includes(kind)) throw new Error('未知的数据类型。');
      const working = createWorkingCopy(this.documents);
      await working[kind].mutate(command);
      return this.commit(await working.snapshot());
    });
  }

  prepareImport(files) {
    return this.enqueue(async () => {
      this.pendingImport = null;
      const incoming = await parseBackupFiles(files);
      const plan = await planImport(this.documents, incoming);
      this.pendingImport = { revision: this.revision, ...plan };
      return structuredClone(plan.counts);
    });
  }

  importBackup() {
    return this.enqueue(async () => {
      const plan = this.pendingImport;
      if (!plan || plan.revision !== this.revision) throw new Error('数据已变化，请重新选择备份并预览。');
      const result = await this.commit(plan.documents);
      this.pendingImport = null;
      return result;
    });
  }

  cancelImport() { this.pendingImport = null; }
  exportBackup() { return this.enqueue(() => createBackup(this.documents)); }
}

module.exports = { MobileRepository };
