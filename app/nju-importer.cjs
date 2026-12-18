const { randomUUID } = require('node:crypto');
const { DEFAULT_PERIODS, rowsOf, parseSemesters, convertCourses } = require('./nju-courses.cjs');

const SCHOOL_ORIGIN = 'https://ehallapp.nju.edu.cn';
const ENTRY = `${SCHOOL_ORIGIN}/jwapp/sys/wdkb/*default/index.do#/xskcb`;
const API = `${SCHOOL_ORIGIN}/jwapp/sys/wdkb/modules/`;
const REQUEST_WORLD = 1001;
const LOGIN_REQUIRED = '登录已过期，请点击“读取学期”重新登录。';
function loginRequired() { return Object.assign(new Error(LOGIN_REQUIRED), { code: 'NJU_LOGIN_REQUIRED' }); }

// Run only read-only course requests in an isolated browser world. Using the
// authenticated page's own origin preserves SameSite cookies without copying
// credentials into the main process or exposing a Node/preload bridge.
async function requestInSchool({ id, url, form }) {
  if (location.origin !== 'https://ehallapp.nju.edu.cn' || !location.pathname.startsWith('/jwapp/sys/wdkb/')) return { loginRequired: true };
  const requests = globalThis.__calenderNjuRequests ||= new Map();
  const controller = new AbortController();
  requests.set(id, controller);
  const timer = setTimeout(() => controller.abort(), 20000);
  try {
    const response = await fetch(url, {
      method: form ? 'POST' : 'GET', credentials: 'same-origin', cache: 'no-store', redirect: 'manual',
      headers: { 'X-Requested-With': 'XMLHttpRequest', ...(form ? { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8' } : {}) },
      ...(form ? { body: new URLSearchParams(form).toString() } : {}), signal: controller.signal,
    });
    if (response.type === 'opaqueredirect' || response.status === 401 || response.status === 403) return { loginRequired: true };
    if (!response.ok) return { error: `学校接口暂时不可用（${response.status}），请稍后重试。` };
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let size = 0, text = '';
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > 5 * 1024 * 1024) { await reader.cancel(); return { error: '学校返回的数据过大，请稍后重试。' }; }
      text += decoder.decode(chunk.value, { stream: true });
    }
    return { text: text + decoder.decode() };
  } catch (error) {
    if (error.name === 'AbortError') return { error: '读取已取消或超时，请重试。' };
    return { error: '读取失败，请确认学校窗口仍已登录，并检查网络后重试。' };
  } finally {
    clearTimeout(timer);
    requests.delete(id);
  }
}

function schoolUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && (url.hostname === 'nju.edu.cn' || url.hostname.endsWith('.nju.edu.cn'));
  } catch { return false; }
}

function courseUrl(value) {
  try {
    const url = new URL(value);
    return url.origin === SCHOOL_ORIGIN && url.pathname.startsWith('/jwapp/sys/wdkb/');
  } catch { return false; }
}

class NjuImporter {
  constructor({ BrowserWindow, session, parent, eventStore, notify }) {
    Object.assign(this, { BrowserWindow, parent, eventStore, notify });
    this.schoolSession = session.fromPartition('nju-course-import');
    this.schoolSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    this.state = { phase: 'idle', message: '', semesters: [], currentId: '' };
    this.preview = null;
    this.requestId = 0;
    this.catalogGeneration = 0;
    this.disposed = false;
  }

  publicState() { return structuredClone({ ...this.state, periods: DEFAULT_PERIODS }); }

  publish(patch) {
    Object.assign(this.state, patch);
    if (!this.disposed) this.notify(this.publicState());
  }

  open({ reload = false } = {}) {
    this.preview = null;
    clearTimeout(this.autoCatalogTimer);
    this.autoCatalogTimer = null;
    this.publish({ phase: 'login', message: '等待学校登录…' });
    if (this.loginWindow && !this.loginWindow.isDestroyed()) {
      if (reload) this.loadEntry(this.loginWindow);
      else { this.loginWindow.show(); this.loginWindow.focus(); }
      return this.publicState();
    }
    const window = new this.BrowserWindow({
      width: 1040, height: 780, minWidth: 780, minHeight: 580,
      show: false, autoHideMenuBar: true,
      title: '南京大学课表登录', backgroundColor: '#ffffff',
      webPreferences: { session: this.schoolSession, contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false },
    });
    this.loginWindow = window;
    const check = () => {
      if (window.isDestroyed()) return;
      const url = window.webContents.getURL();
      if (schoolUrl(url)) window.setTitle(`南京大学课表 — ${new URL(url).hostname}`);
      if (schoolUrl(url) && !courseUrl(url) && !this.catalogRequest) {
        this.publish({ phase: 'login', message: '等待学校登录…' });
        window.show(); window.focus();
      }
      if (courseUrl(url) && this.state.phase !== 'ready') this.autoReadSemesters();
    };
    window.webContents.on('page-title-updated', event => event.preventDefault());
    window.webContents.on('will-navigate', (event, url) => { if (!schoolUrl(url)) event.preventDefault(); });
    window.webContents.on('will-redirect', (event, url) => { if (!schoolUrl(url)) event.preventDefault(); });
    window.webContents.setWindowOpenHandler(({ url }) => {
      if (schoolUrl(url)) window.loadURL(url).catch(() => {});
      return { action: 'deny' };
    });
    window.webContents.on('did-finish-load', check);
    window.webContents.on('did-navigate-in-page', check);
    window.once('ready-to-show', () => {
      const url = window.webContents.getURL();
      if (schoolUrl(url) && !courseUrl(url)) { window.show(); window.focus(); }
    });
    window.on('closed', () => {
      if (this.loginWindow === window) this.loginWindow = null;
      this.catalogGeneration++;
      clearTimeout(this.autoCatalogTimer);
      this.autoCatalogTimer = null;
      if (this.state.phase !== 'ready') this.publish({ phase: 'idle', message: '' });
    });
    this.loadEntry(window);
    return this.publicState();
  }

  loadEntry(window) {
    window.loadURL(ENTRY).catch(error => {
      if (window.isDestroyed() || this.disposed || (error.code === 'ERR_ABORTED' && schoolUrl(window.webContents.getURL()))) return;
      this.publish({ phase: 'error', message: '学校页面暂时无法打开，请检查网络或校园网连接后重试。' });
    });
  }

  async readOrLogin() {
    const generation = this.catalogGeneration;
    this.preview = null;
    if (!this.loginWindow || this.loginWindow.isDestroyed() || !courseUrl(this.loginWindow.webContents.getURL())) return this.open();
    try { return await this.readSemesters(); }
    catch (error) {
      if (generation !== this.catalogGeneration || this.disposed) return this.publicState();
      if (error.code === 'NJU_LOGIN_REQUIRED') return this.open({ reload: true });
      throw error;
    }
  }

  async request(path, form) {
    const window = this.loginWindow;
    if (!window || window.isDestroyed() || !courseUrl(window.webContents.getURL())) throw loginRequired();
    const code = `(${requestInSchool.toString()})(${JSON.stringify({ id: randomUUID(), url: `${API}${path}`, form })})`;
    let result;
    try { result = await window.webContents.executeJavaScriptInIsolatedWorld(REQUEST_WORLD, [{ code }]); }
    catch {
      if (window.isDestroyed() || !courseUrl(window.webContents.getURL())) throw loginRequired();
      throw new Error('学校页面已切换，请重新读取学期。');
    }
    if (result.loginRequired) throw loginRequired();
    if (result.error) throw new Error(result.error);
    try { return JSON.parse(result.text); }
    catch { throw new Error('登录状态可能已过期，请在学校窗口重新登录后再读取。'); }
  }

  autoReadSemesters(attempt = 0) {
    const generation = this.catalogGeneration;
    if (this.disposed || !this.loginWindow || this.loginWindow.isDestroyed() ||
        !courseUrl(this.loginWindow.webContents.getURL()) || this.state.phase === 'ready') return;
    this.readSemesters().catch(() => {
      // The school's page may finish loading before its role/session setup.
      // Retry briefly so login normally leads straight to semester selection.
      if (attempt >= 2 || this.disposed || generation !== this.catalogGeneration || this.autoCatalogTimer) return;
      this.autoCatalogTimer = setTimeout(() => {
        this.autoCatalogTimer = null;
        this.autoReadSemesters(attempt + 1);
      }, 800 * (attempt + 1));
    });
  }

  readSemesters() {
    if (this.catalogRequest) return this.catalogRequest;
    const generation = this.catalogGeneration;
    this.publish({ phase: 'loading', message: '正在读取学期…' });
    this.catalogRequest = (async () => {
      try {
        const [current, semesters] = await Promise.all([
          this.request('jshkcb/dqxnxq.do'), this.request('jshkcb/cxjcs.do'),
        ]);
        if (generation !== this.catalogGeneration || this.disposed) throw new Error('本次读取已取消。');
        const catalog = parseSemesters(current, semesters);
        this.publish({ phase: 'ready', message: '已读取学期，请选择并核对起始日、作息时间。', ...catalog });
        if (this.loginWindow && !this.loginWindow.isDestroyed()) this.loginWindow.hide();
        if (!this.parent.isDestroyed()) { this.parent.show(); this.parent.focus(); }
        return this.publicState();
      } catch (error) {
        if (generation === this.catalogGeneration && !this.disposed) this.publish({
          phase: error.code === 'NJU_LOGIN_REQUIRED' ? 'login' : 'error', message: error.message,
        });
        throw error;
      } finally { this.catalogRequest = null; }
    })();
    return this.catalogRequest;
  }

  async makePreview(options) {
    if (!options || !this.state.semesters.some(semester => semester.id === options.semesterId)) throw new Error('请先登录并选择已读取的学期。');
    const requestId = ++this.requestId;
    this.preview = null;
    const rows = [];
    let expectedTotal;
    for (let page = 1; page <= 20; page++) {
      const payload = await this.request('xskcb/cxxszhxqkb.do', { XNXQDM: options.semesterId, pageSize: '500', pageNumber: String(page) });
      const table = rowsOf(payload, 'cxxszhxqkb');
      const total = Number(table.totalSize);
      if (!Number.isSafeInteger(total) || total < 0 || total > 10000) throw new Error('学校返回的课程总数有误，未生成导入预览。');
      if ((expectedTotal !== undefined && total !== expectedTotal) ||
          (table.pageNumber !== undefined && Number(table.pageNumber) !== page) || rows.length + table.rows.length > total) {
        throw new Error('读取期间课表或分页数据发生变化，请重新预览；现有日程未修改。');
      }
      expectedTotal = total;
      rows.push(...table.rows);
      if (rows.length >= total) break;
      if (!table.rows.length || page === 20) throw new Error('课表尚未读取完整，请重试；现有日程未修改。');
    }
    if (requestId !== this.requestId) throw new Error('本次读取已取消，请重新生成预览。');
    const batch = convertCourses({ ...options, rows });
    const replace = options.replace === true && batch.warnings.length === 0;
    const plan = await this.eventStore.previewCourses(batch.events, options.semesterId, replace);
    if (requestId !== this.requestId) throw new Error('本次读取已取消，请重新生成预览。');
    const token = randomUUID();
    this.preview = { token, events: batch.events, semesterId: options.semesterId, replace, revision: plan.revision };
    return {
      token, events: batch.events.map(({ origin, ...event }) => event),
      courseCount: batch.courseCount, warnings: batch.warnings, sourceRows: batch.sourceRows,
      replace, counts: plan.counts,
    };
  }

  async commit(token) {
    if (!this.preview || token !== this.preview.token) throw new Error('预览已过期，请重新生成。');
    const preview = this.preview;
    this.preview = null;
    return this.eventStore.importCourses(preview.events, preview.semesterId, preview.replace, preview.revision);
  }

  cancel() {
    this.preview = null;
    this.requestId++;
    this.catalogGeneration++;
    clearTimeout(this.autoCatalogTimer);
    this.autoCatalogTimer = null;
    if (this.loginWindow && !this.loginWindow.isDestroyed()) {
      this.loginWindow.webContents.executeJavaScriptInIsolatedWorld(REQUEST_WORLD, [{ code: 'globalThis.__calenderNjuRequests?.forEach(controller => controller.abort()); null;' }]).catch(() => {});
      this.loginWindow.hide();
    }
  }

  dispose() {
    this.disposed = true;
    this.cancel();
    if (this.loginWindow && !this.loginWindow.isDestroyed()) this.loginWindow.destroy();
  }
}

module.exports = { NjuImporter, ENTRY, schoolUrl, courseUrl };
