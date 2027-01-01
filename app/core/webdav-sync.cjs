const model = require('./sync-model.cjs');
const BASE_URL = 'https://dav.jianguoyun.com/dav/';
const INTERVAL = 45000;
function config(input = {}, previous = {}) {
  const username = String(input.username ?? previous.username ?? '').trim();
  const folder = String(input.folder ?? previous.folder ?? 'CalenderSync').trim().replace(/^\/+|\/+$/g, '');
  const enabled = input.enabled === true;
  if (username.length > 200 || /[\r\n:]/.test(username)) throw new Error('坚果云账号格式无效。');
  if (!folder || folder.length > 160 || folder.split('/').some(part => !part || part === '.' || part === '..' || /[\\<>:"|?*%\x00-\x1f]/.test(part))) throw new Error('请输入有效的同步目录，例如 CalenderSync。');
  if (enabled && (!username || !(input.password || (previous.hasPassword && username === previous.username)))) throw new Error('请填写坚果云账号和第三方应用密码。');
  if (input.password !== undefined && (typeof input.password !== 'string' || input.password.length > 1000 || /[\r\n]/.test(input.password))) throw new Error('应用密码格式无效。');
  return { username, folder, enabled, ...(input.password ? { password: input.password } : {}) };
}
function xmlText(value) {
  return value.replace(/&(?:amp|lt|gt|quot|apos);|&#(?:x[0-9a-f]+|\d+);/gi, match => {
    const named = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&apos;': "'" };
    if (named[match]) return named[match];
    return String.fromCodePoint(parseInt(match.slice(match[2] === 'x' ? 3 : 2, -1), match[2] === 'x' ? 16 : 10));
  });
}
function listing(xml, directory) {
  if (typeof xml !== 'string' || xml.length > 1024 * 1024 || !/<(?:[\w-]+:)?multistatus[\s>]/i.test(xml)) throw new Error('坚果云目录响应格式无效。');
  const result = [];
  for (const match of xml.matchAll(/<(?:[\w-]+:)?response[\s>][\s\S]*?<\/(?:[\w-]+:)?response\s*>/gi)) {
    const href = /<(?:[\w-]+:)?href\s*>([\s\S]*?)<\//i.exec(match[0])?.[1];
    const etag = /<(?:[\w-]+:)?getetag\s*>([\s\S]*?)<\//i.exec(match[0])?.[1];
    if (!href) continue;
    const url = new URL(xmlText(href.trim()), BASE_URL);
    const base = new URL(directory, BASE_URL);
    if (url.origin !== base.origin || !url.pathname.startsWith(base.pathname)) continue;
    const name = decodeURIComponent(url.pathname.slice(base.pathname.length));
    if (/^[a-zA-Z0-9-]{1,80}\.json$/.test(name)) result.push({ name, etag: etag ? xmlText(etag.trim()) : '' });
  }
  if (result.length > 64) throw new Error('同步目录中的设备文件超过 64 份，请使用新的专用目录。');
  return result;
}
function failure(status) {
  const message = status === 401 || status === 403 ? '坚果云授权失败，请检查账号与第三方应用密码。'
    : status === 429 || status === 503 ? '坚果云暂时限流或繁忙，将延后自动重试。'
    : status === 507 ? '坚果云流量或存储额度不足，请检查账户用量。'
    : status === 412 ? '云端文件刚有变化，将重新读取后重试。'
    : `坚果云请求失败（${status}），本机数据已保留。`;
  return Object.assign(new Error(message), { status });
}
class WebDavSync {
  constructor({ repository, settings, request, onStatus = () => {}, onData = () => {}, canSync = () => true, now = () => Date.now() }) {
    Object.assign(this, { repository, settings, request, onStatus, onData, canSync, now });
    repository.canApplySync = canSync;
    this.cache = new Map(); this.failures = 0; this.lastAttempt = 0;
    this.state = { phase: 'disabled', lastSuccess: null, error: '', conflicts: [] };
  }
  publicState() { return { ...this.state, config: { ...this.options }, intervalSeconds: 45 }; }
  emit(patch) { Object.assign(this.state, patch); this.onStatus(this.publicState()); }
  async start() {
    this.options = await this.settings.load();
    this.emit({ phase: this.options.enabled ? 'waiting' : 'disabled' });
    if (this.options.enabled) this.schedule(1000);
    return this.publicState();
  }
  stop() { clearTimeout(this.timer); this.timer = null; }
  schedule(delay = INTERVAL) {
    if (!this.options?.enabled) return;
    this.stop();
    this.timer = setTimeout(() => this.sync().catch(() => {}), delay);
    this.timer.unref?.();
  }
  changed() {
    if (!this.options?.enabled || this.running) return;
    if (this.state.phase !== 'error') this.emit({ phase: 'waiting' });
    // Leave room in the free account's request budget for both devices.
    this.schedule(Math.max(2000, 30000 - (this.now() - this.lastAttempt), (this.retryAt || 0) - this.now()));
  }
  resume() {
    if (!this.rateLimited) { this.retryAt = 0; this.failures = 0; }
    this.changed();
  }
  async configure(input) {
    if (this.running) await this.running.catch(() => {});
    this.stop();
    const previous = this.options || await this.settings.load();
    const next = config(input, previous);
    this.options = await this.settings.save(next);
    try {
      if (previous.username && (next.username !== previous.username || next.folder !== previous.folder)) await this.repository.resetSync();
    } catch (error) {
      this.options = await this.settings.save({ ...next, password: undefined, enabled: false });
      this.emit({ phase: 'disabled', error: '本地同步状态未能重建，自动同步已关闭。' });
      throw error;
    }
    this.cache.clear(); this.failures = 0; this.retryAt = 0; this.lastAttempt = 0; this.rateLimited = false;
    this.emit({ phase: next.enabled ? 'waiting' : 'disabled', error: '', lastSuccess: null, conflicts: [] });
    if (next.enabled) this.schedule(1000);
    return this.publicState();
  }
  async call(method, path, body, headers = {}) {
    const result = await this.request({ method, path, body, headers });
    if (![200, 201, 204, 207, 304, 404, 405].includes(result.status)) throw failure(result.status);
    return result;
  }
  sync() {
    if (this.running) return this.running;
    if (!this.options?.enabled) return Promise.resolve(this.publicState());
    if (this.retryAt > this.now()) { this.schedule(this.retryAt - this.now()); return Promise.resolve(this.publicState()); }
    if (!this.canSync()) { this.schedule(5000); return Promise.resolve(this.publicState()); }
    if (this.lastAttempt && this.now() - this.lastAttempt < 30000) { this.changed(); return Promise.resolve(this.publicState()); }
    this.lastAttempt = this.now();
    this.running = this.cycle().catch(error => {
      this.failures++;
      this.rateLimited = error.status === 429 || error.status === 503;
      const wait = error.status === 429 || error.status === 503 ? 1800000 : Math.min(600000, INTERVAL * 2 ** Math.min(this.failures - 1, 4));
      this.retryAt = this.now() + wait;
      this.emit({ phase: 'error', error: error.message || '同步未完成，请检查网络或本地存储。已有数据和待上传修改已保留。' });
      return this.publicState();
    }).finally(() => { this.running = null; this.schedule(Math.max(INTERVAL, (this.retryAt || 0) - this.now())); });
    return this.running;
  }
  async cycle() {
    this.emit({ phase: 'syncing', error: '' });
    const directory = this.options.folder.split('/').map(encodeURIComponent).join('/') + '/';
    let response = await this.call('PROPFIND', directory, '<?xml version="1.0"?><d:propfind xmlns:d="DAV:"><d:prop><d:getetag/></d:prop></d:propfind>', { Depth: '1', 'Content-Type': 'application/xml; charset=utf-8' });
    if (response.status === 404) {
      let part = '';
      for (const name of directory.split('/').filter(Boolean)) {
        part += name + '/';
        const created = await this.call('MKCOL', part);
        if (![201, 405].includes(created.status)) throw failure(created.status);
      }
      response = await this.call('PROPFIND', directory, '<?xml version="1.0"?><d:propfind xmlns:d="DAV:"><d:prop><d:getetag/></d:prop></d:propfind>', { Depth: '1', 'Content-Type': 'application/xml; charset=utf-8' });
    }
    if (response.status !== 207) throw failure(response.status);
    const files = listing(response.body, directory);
    const remotes = [];
    for (const file of files) {
      let cached = this.cache.get(file.name);
      if (!cached || !file.etag || cached.etag !== file.etag) {
        const downloaded = await this.call('GET', directory + file.name);
        if (downloaded.status !== 200) throw failure(downloaded.status);
        const replica = model.parse(downloaded.body);
        if (file.name !== `${replica.deviceId}.json`) throw new Error('同步设备文件名与内容不匹配。');
        cached = { etag: downloaded.headers?.etag || file.etag, replica };
        this.cache.set(file.name, cached);
      }
      remotes.push(cached.replica);
    }
    // Re-read/capture inside the repository transaction: edits made during the
    // HTTP requests must be included. Incomplete downloads never partially apply.
    if (!this.canSync()) { this.emit({ phase: 'waiting' }); return this.publicState(); }
    const result = await this.repository.mergeSync(remotes);
    if (result.deferred) { this.emit({ phase: 'waiting' }); return this.publicState(); }
    if (result.changed) await this.onData();
    const replica = result.replica;
    const payload = model.stable(model.wire(replica));
    if (new TextEncoder().encode(payload).length > model.MAX_SYNC_BYTES) throw new Error('同步数据超过 8 MB，请先整理数据。');
    const ownName = `${replica.deviceId}.json`;
    const own = files.find(file => file.name === ownName);
    const cached = this.cache.get(ownName);
    const existing = cached ? model.stable(cached.replica) : null;
    if (payload !== existing || !own) {
      const condition = own ? (cached.etag ? { 'If-Match': cached.etag } : {}) : { 'If-None-Match': '*' };
      const uploaded = await this.call('PUT', directory + ownName, payload, { 'Content-Type': 'application/json; charset=utf-8', ...condition });
      if (![200, 201, 204].includes(uploaded.status)) throw failure(uploaded.status);
      this.cache.set(ownName, { etag: uploaded.headers?.etag || '', replica: model.wire(replica) });
    }
    this.failures = 0; this.retryAt = 0; this.rateLimited = false;
    this.emit({ phase: 'idle', lastSuccess: new Date(this.now()).toISOString(), error: '', conflicts: model.conflicts(replica) });
    return this.publicState();
  }
  async resolve(input) {
    const result = await this.repository.resolveSync(input);
    this.emit({ conflicts: model.conflicts(result) });
    await this.onData(); this.changed();
    return this.publicState();
  }
}
module.exports = { WebDavSync, config, listing, BASE_URL, INTERVAL };
