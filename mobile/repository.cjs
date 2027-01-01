const { createWorkingCopy } = require('../app/core/documents.cjs');
const { MAX_BACKUP_BYTES, FORMAT, normalizeDocuments, createBackup, parseBackupFiles, planImport } = require('../app/core/backup.cjs');
const { validateItems: validateCountdownItems, applyCommand: applyCountdownCommand } = require('../app/core/countdown-document.cjs');
const syncModel = require('../app/core/sync-model.cjs');

const SNAPSHOT_FORMAT = 'calender-mobile';
const SNAPSHOT_VERSION = 2;
const COUNTDOWNS_VERSION = 1;

function emptyCountdowns() {
  return { version: COUNTDOWNS_VERSION, items: [] };
}

function validateCountdownsDocument(document) {
  if (document === undefined) return emptyCountdowns();
  if (!document || document.version !== COUNTDOWNS_VERSION || !Array.isArray(document.items)) {
    throw new Error('特殊日数据格式有误。');
  }
  return { version: COUNTDOWNS_VERSION, items: validateCountdownItems(document.items) };
}

async function parseV2Backup(value) {
  if (!value || typeof value !== 'object' || value.format !== FORMAT || value.version !== 2) {
    throw new Error('不支持这个备份格式或版本。');
  }
  if (!value.tasks || !value.events || !value.countdowns || value.countdowns.version !== COUNTDOWNS_VERSION ||
      !Array.isArray(value.countdowns.items)) {
    throw new Error('完整备份内容不完整。');
  }
  const normalized = await normalizeDocuments({ tasks: value.tasks, events: value.events });
  return {
    tasks: normalized.tasks,
    events: normalized.events,
    countdowns: { version: COUNTDOWNS_VERSION, items: validateCountdownItems(value.countdowns.items) },
  };
}

// All changes (including two-document imports and special days) commit as one storage transaction.
class MobileRepository {
  constructor(storage) {
    this.storage = storage;
    this.queue = Promise.resolve();
  }

  async load() {
    if (this.documents) return;
    const saved = await this.storage.read();
    this.revision = saved.revision;
    if (saved.data === null) {
      this.documents = { ...await normalizeDocuments({}), countdowns: emptyCountdowns() };
      return;
    }
    let value;
    try { value = JSON.parse(saved.data); }
    catch { throw new Error('手机数据无法读取，原数据已保留。请重试或从备份恢复。'); }
    if (!value || value.format !== SNAPSHOT_FORMAT || !value.tasks || !value.events) {
      throw new Error('手机数据版本不受支持，原数据已保留。');
    }
    if (value.version === 1) {
      // v1 snapshots predate special days. Build the candidate first and let
      // commit publish it only after the transaction succeeds; a failed save
      // leaves the repository unloaded so the next read retries the migration.
      const normalized = await normalizeDocuments(value);
      await this.commit({ ...normalized, countdowns: emptyCountdowns() });
      return;
    }
    if (value.version !== SNAPSHOT_VERSION) {
      throw new Error('手机数据版本不受支持，原数据已保留。');
    }
    const normalized = await normalizeDocuments(value);
    const countdowns = validateCountdownsDocument(value.countdowns);
    if (value.sync) syncModel.parse(JSON.stringify(syncModel.wire(value.sync)));
    this.documents = { ...normalized, countdowns, ...(value.sync ? { sync: value.sync } : {}) };
  }

  enqueue(action) {
    const operation = this.queue.then(async () => { await this.load(); return action(); });
    this.queue = operation.catch(() => {});
    return operation;
  }

  async commit(documents, sync = this.documents?.sync) {
    const payload = {
      format: SNAPSHOT_FORMAT, version: SNAPSHOT_VERSION,
      tasks: documents.tasks, events: documents.events,
      countdowns: validateCountdownsDocument(documents.countdowns),
    };
    if (sync) payload.sync = syncModel.capture(sync, payload);
    const data = JSON.stringify(payload);
    if (new TextEncoder().encode(data).byteLength > MAX_BACKUP_BYTES) throw new Error('手机数据超过 24 MB，请先整理数据。');
    const saved = await this.storage.commit({ data, expectedRevision: this.revision });
    this.revision = saved.revision;
    this.documents = structuredClone(payload);
    this.onChange?.();
    return structuredClone(this.documents);
  }

  resetSync() {
    return this.enqueue(() => this.commit(this.documents, syncModel.seed(this.documents, globalThis.crypto.randomUUID())));
  }

  mergeSync(remotes) {
    return this.enqueue(async () => {
      if (this.canApplySync && !this.canApplySync()) return { deferred: true };
      const local = this.documents.sync || syncModel.seed(this.documents, globalThis.crypto.randomUUID());
      const merged = syncModel.merge(syncModel.capture(local, this.documents), remotes);
      const normalized = { ...await normalizeDocuments(merged.baseline), countdowns: validateCountdownsDocument(merged.baseline.countdowns) };
      const before = { tasks: this.documents.tasks, events: this.documents.events, countdowns: this.documents.countdowns };
      const changed = syncModel.stable(before) !== syncModel.stable(normalized);
      if (!this.documents.sync || syncModel.stable(local) !== syncModel.stable(merged) || changed) await this.commit(normalized, merged);
      return { replica: structuredClone(this.documents.sync), changed };
    });
  }

  resolveSync({ kind, id, vector }) {
    return this.enqueue(async () => {
      if (!this.documents.sync) throw new Error('尚未启用同步。');
      const next = syncModel.resolve(this.documents.sync, kind, id, vector);
      const normalized = { ...await normalizeDocuments(next.baseline), countdowns: validateCountdownsDocument(next.baseline.countdowns) };
      await this.commit(normalized, next);
      return structuredClone(this.documents.sync);
    });
  }

  read() { return this.enqueue(() => structuredClone(this.documents)); }

  mutate(kind, command) {
    return this.enqueue(async () => {
      if (!['tasks', 'events', 'countdowns'].includes(kind)) throw new Error('未知的数据类型。');
      if (kind === 'countdowns') {
        const countdowns = {
          version: COUNTDOWNS_VERSION,
          items: applyCountdownCommand(this.documents.countdowns.items, command, () => globalThis.crypto.randomUUID()),
        };
        return this.commit({ ...this.documents, countdowns });
      }
      const working = createWorkingCopy(this.documents);
      await working[kind].mutate(command);
      return this.commit({ ...await working.snapshot(), countdowns: structuredClone(this.documents.countdowns) });
    });
  }

  prepareImport(files) {
    return this.enqueue(async () => {
      this.pendingImport = null;
      const sniffed = [];
      for (const file of files) {
        try { sniffed.push(JSON.parse(String(file.text).replace(/^\uFEFF/, ''))); }
        catch { sniffed.push(null); }
      }
      const complete = sniffed.filter(value => value && value.format === FORMAT && value.version === 2);
      if (complete.length) {
        if (files.length !== 1) throw new Error('完整备份请单独选择一份文件。');
        const incoming = await parseV2Backup(sniffed[0]);
        const tasksEvents = await planImport(this.documents, incoming);
        const existingIds = new Set(this.documents.countdowns.items.map(item => item.id));
        const additions = incoming.countdowns.items.filter(item => !existingIds.has(item.id));
        const plan = {
          documents: {
            ...tasksEvents.documents,
            countdowns: {
              version: COUNTDOWNS_VERSION,
              items: validateCountdownItems([...this.documents.countdowns.items, ...additions]),
            },
          },
          counts: {
            ...tasksEvents.counts,
            countdowns: additions.length,
            skippedCountdowns: incoming.countdowns.items.length - additions.length,
          },
        };
        this.pendingImport = { revision: this.revision, ...plan };
        return structuredClone(plan.counts);
      }
      const incoming = await parseBackupFiles(files);
      const plan = await planImport(this.documents, incoming);
      plan.documents = { ...plan.documents, countdowns: structuredClone(this.documents.countdowns) };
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

  exportBackupV2() {
    return this.enqueue(async () => {
      const normalized = await normalizeDocuments(this.documents);
      const backup = {
        format: FORMAT, version: 2, exportedAt: new Date().toISOString(),
        ...normalized,
        countdowns: { version: COUNTDOWNS_VERSION, items: structuredClone(this.documents.countdowns.items) },
      };
      if (new TextEncoder().encode(JSON.stringify(backup)).byteLength > MAX_BACKUP_BYTES) {
        throw new Error('备份数据超过 24 MB，请先整理数据。');
      }
      return backup;
    });
  }
}

module.exports = { MobileRepository, SNAPSHOT_VERSION };
