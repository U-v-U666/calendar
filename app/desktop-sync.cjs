const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { writeJson } = require('./storage.cjs');
const model = require('./core/sync-model.cjs');
const { normalizeDocuments } = require('./core/backup.cjs');
const { validateItems } = require('./core/countdown-document.cjs');
const { BASE_URL, config } = require('./core/webdav-sync.cjs');

class DesktopSyncRepository {
  constructor(directory, tasks, events, countdowns) {
    Object.assign(this, { directory, tasks, events, countdowns });
    this.file = path.join(directory, 'webdav-replica.json');
    this.queue = Promise.resolve(); this.loaded = false;
  }
  async snapshot() {
    const [tasks, events, items] = await Promise.all([this.tasks.read(), this.events.read(), this.countdowns.read()]);
    return { tasks: { version: 1, tasks, categories: this.tasks.categories }, events: { version: 1, events, categories: this.events.categories }, countdowns: { version: 1, items } };
  }
  async validate(documents) {
    return { ...await normalizeDocuments(documents), countdowns: { version: 1, items: validateItems(documents.countdowns.items) } };
  }
  async apply(documents) {
    const data = await this.validate(documents);
    await this.tasks.mutate({ type: 'replaceAll', ...data.tasks });
    await this.events.mutate({ type: 'replaceAll', ...data.events });
    await this.countdowns.mutate({ type: 'replaceAll', items: data.countdowns.items });
  }
  async load() {
    if (this.loaded) return;
    let saved;
    try { saved = JSON.parse(await fs.readFile(this.file, 'utf8')); }
    catch (error) { if (error.code !== 'ENOENT') throw new Error('同步状态文件无法读取，原数据已保留。'); }
    if (saved) {
      model.parse(JSON.stringify(model.wire(saved.replica)));
      this.replica = saved.replica;
      this.pending = saved.pending;
      if (this.pending) await this.finishPending();
    }
    this.loaded = true;
  }
  enqueue(action) {
    const operation = this.queue.then(async () => {
      await this.load();
      if (this.pending) await this.finishPending();
      return action();
    });
    this.queue = operation.catch(() => {});
    return operation;
  }
  async persist(pending = null) {
    await writeJson(this.file, { replica: this.replica, pending }, { compact: true });
  }
  async finishPending() {
    await this.apply(this.pending);
    await this.persist();
    this.pending = null;
  }
  local(action) {
    return this.enqueue(async () => {
      const result = await action();
      // Legacy files remain the durable outbox even if a metadata write fails:
      // the next capture diffs them against the last committed baseline.
      // Do not turn a successful business write into a failed UI action if a
      // separate sync metadata write cannot complete. The next sync captures it.
      this.onChange?.();
      return result;
    });
  }
  resetSync() {
    return this.enqueue(async () => {
      const next = model.seed(await this.snapshot(), randomUUID());
      await writeJson(this.file, { replica: next, pending: null }, { compact: true });
      this.replica = next;
    });
  }
  async publish(next, documents) {
    const data = await this.validate(documents);
    // Journal the complete transaction before touching any of the three files.
    await writeJson(this.file, { replica: next, pending: data }, { compact: true });
    this.replica = next; this.pending = data;
    await this.finishPending();
  }
  mergeSync(remotes) {
    return this.enqueue(async () => {
      if (this.canApplySync && !this.canApplySync()) return { deferred: true };
      const current = await this.snapshot();
      const local = this.replica || model.seed(current, randomUUID());
      const next = model.merge(model.capture(local, current), remotes);
      const changed = model.stable(current) !== model.stable(next.baseline);
      if (changed) {
        const backup = path.join(this.directory, 'before-first-cloud-sync.json');
        try { await fs.writeFile(backup, JSON.stringify({ format: 'calender-backup', version: 2, exportedAt: new Date().toISOString(), ...current }), { flag: 'wx' }); }
        catch (error) { if (error.code !== 'EEXIST') throw error; }
        await this.publish(next, next.baseline);
      } else if (!this.replica || model.stable(this.replica) !== model.stable(next)) {
        await writeJson(this.file, { replica: next, pending: null }, { compact: true });
        this.replica = next;
      }
      return { replica: structuredClone(this.replica), changed };
    });
  }
  resolveSync({ kind, id, vector }) {
    return this.enqueue(async () => {
      if (!this.replica) throw new Error('尚未启用同步。');
      const next = model.resolve(model.capture(this.replica, await this.snapshot()), kind, id, vector);
      await this.publish(next, next.baseline);
      return structuredClone(next);
    });
  }
}

function desktopSettings(directory, safeStorage) {
  const file = path.join(directory, 'webdav-settings.json');
  let saved;
  const loadRaw = async () => {
    if (saved) return saved;
    try { saved = JSON.parse(await fs.readFile(file, 'utf8')); }
    catch (error) { if (error.code !== 'ENOENT') throw new Error('同步配置读取失败。'); saved = { enabled: false, username: '', folder: 'CalenderSync' }; }
    return saved;
  };
  const publicConfig = data => ({ enabled: data.enabled === true, username: data.username, folder: data.folder, hasPassword: !!data.password });
  return {
    async load() { return publicConfig(await loadRaw()); },
    async save(input) {
      const previous = await loadRaw();
      const next = config(input, publicConfig(previous));
      if ((next.enabled || next.password) && !safeStorage.isEncryptionAvailable()) throw new Error('Windows 安全凭据存储不可用，未保存应用密码。');
      const password = next.password ? safeStorage.encryptString(next.password).toString('base64') : (next.username === previous.username ? previous.password : undefined);
      const data = { ...next, password };
      await writeJson(file, data, { compact: true }); saved = data;
      return publicConfig(data);
    },
    async request({ method, path: remotePath, body, headers }) {
      const data = await loadRaw();
      const password = safeStorage.decryptString(Buffer.from(data.password, 'base64'));
      const url = new URL(remotePath, BASE_URL);
      if (!url.href.startsWith(BASE_URL) || !['GET', 'PUT', 'PROPFIND', 'MKCOL'].includes(method)) throw new Error('不允许的同步请求。');
      const response = await fetch(url, { method, headers: { ...headers, Authorization: `Basic ${Buffer.from(`${data.username}:${password}`).toString('base64')}` }, body, redirect: 'error', signal: AbortSignal.timeout(20000) });
      const reader = response.body?.getReader();
      const parts = []; let size = 0;
      if (reader) try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          size += value.length;
          if (size > model.MAX_SYNC_BYTES) throw new Error('同步响应过大。');
          parts.push(value);
        }
      } finally { await reader.cancel(); }
      return { status: response.status, body: Buffer.concat(parts).toString('utf8'), headers: { etag: response.headers.get('etag') || '' } };
    },
  };
}
module.exports = { DesktopSyncRepository, desktopSettings };
