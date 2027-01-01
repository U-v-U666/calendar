const { app, BrowserWindow, ipcMain, Menu, nativeImage, nativeTheme, session, dialog, safeStorage } = require('electron');
const path = require('node:path');
const { mkdirSync } = require('node:fs');
const { pathToFileURL } = require('node:url');
const { TaskStore } = require('./store.cjs');
const { EventStore } = require('./event-store.cjs');
const { CountdownStore } = require('./countdown-store.cjs');
const { NjuImporter } = require('./nju-importer.cjs');
const { createBackup } = require('./core/backup.cjs');
const { writeJson } = require('./storage.cjs');
const { observeTouchpad } = require('./touchpad.cjs');
const { DesktopSyncRepository, desktopSettings } = require('./desktop-sync.cjs');
const { WebDavSync } = require('./core/webdav-sync.cjs');

const dataDirectory = process.env.CALENDER_DATA_DIR || (app.isPackaged
  ? path.join(path.dirname(process.execPath), 'data')
  : path.join(__dirname, '..', '.local-data'));
mkdirSync(dataDirectory, { recursive: true });
app.setPath('userData', dataDirectory);
app.setName('Calender');
const store = new TaskStore(dataDirectory);
const eventStore = new EventStore(dataDirectory);
const countdownStore = new CountdownStore(dataDirectory);
const syncRepository = new DesktopSyncRepository(dataDirectory, store, eventStore, countdownStore);
let cloudSync, syncReady, syncEditing = false;
const page = path.join(__dirname, 'index.html');
let mainWindow;
let njuImporter;

function trusted(event) {
  if (!mainWindow || event.sender !== mainWindow.webContents ||
      event.senderFrame !== mainWindow.webContents.mainFrame ||
      event.senderFrame.url !== pathToFileURL(page).href) {
    throw new Error('无效的请求来源。');
  }
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1180, height: 820, minWidth: 850, minHeight: 640,
    title: 'Calender', frame: false, show: false,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#111516' : '#fafaf9',
    icon: path.join(__dirname, 'assets', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true, nodeIntegration: false, sandbox: true,
      backgroundThrottling: process.env.CALENDER_TEST_MODE !== '1',
    },
  });
  mainWindow.loadFile(page);
  observeTouchpad(mainWindow);
  njuImporter = new NjuImporter({
    BrowserWindow, session, parent: mainWindow, eventStore,
    notify: state => { if (!mainWindow.isDestroyed()) mainWindow.webContents.send('nju:state', state); },
  });
  mainWindow.on('closed', () => njuImporter.dispose());
  mainWindow.once('ready-to-show', () => {
    if (process.env.CALENDER_TEST_MODE !== '1') mainWindow.show();
  });
  let readyToClose = false;
  mainWindow.on('close', event => {
    if (readyToClose) return;
    event.preventDefault();
    cloudSync?.stop();
    Promise.all([store.queue, eventStore.queue, countdownStore.queue, syncRepository.queue]).finally(() => {
      readyToClose = true;
      mainWindow.close();
    });
  });
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-navigate', event => event.preventDefault());
  mainWindow.webContents.session.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false));
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });
  app.whenReady().then(() => {
    nativeTheme.themeSource = 'system';
    Menu.setApplicationMenu(null);
    ipcMain.handle('backup:export', async event => {
      trusted(event);
      try {
        const { tasks: taskDocument, events: eventDocument } = await syncRepository.enqueue(() => syncRepository.snapshot());
        const backup = await createBackup({
          tasks: taskDocument,
          events: eventDocument,
        });
        const result = await dialog.showSaveDialog(mainWindow, {
          title: '导出日程与任务备份',
          defaultPath: path.join(app.getPath('documents'), `Calender-${new Date().toISOString().slice(0, 10)}.json`),
          filters: [{ name: 'Calender JSON 备份', extensions: ['json'] }],
        });
        if (result.canceled || !result.filePath) return { ok: true, canceled: true };
        const destination = path.resolve(result.filePath).toLowerCase();
        if ([store.file, eventStore.file, countdownStore.file, syncRepository.file, path.join(dataDirectory, 'webdav-settings.json')].some(file => path.resolve(file).toLowerCase() === destination)) {
          throw new Error('请选择数据文件之外的位置保存备份，避免覆盖正在使用的记录。');
        }
        await writeJson(result.filePath, backup, { compact: true });
        return { ok: true, canceled: false };
      } catch (error) { return { ok: false, error: error.message }; }
    });
    ipcMain.handle('tasks:read', async event => {
      trusted(event);
      try { return await syncRepository.enqueue(async () => ({ ok: true, tasks: await store.read(), categories: store.categories })); }
      catch (error) { return { ok: false, error: error.message }; }
    });
    ipcMain.handle('tasks:mutate', async (event, command) => {
      trusted(event);
      try { return await syncRepository.local(async () => ({ ok: true, tasks: await store.mutate(command), categories: store.categories })); }
      catch (error) { return { ok: false, error: error.message }; }
    });
    ipcMain.handle('events:read', async event => {
      trusted(event);
      try { return await syncRepository.enqueue(async () => ({ ok: true, events: await eventStore.read(), categories: eventStore.categories })); }
      catch (error) { return { ok: false, error: error.message }; }
    });
    ipcMain.handle('events:mutate', async (event, command) => {
      trusted(event);
      try { return await syncRepository.local(async () => ({ ok: true, events: await eventStore.mutate(command), categories: eventStore.categories })); }
      catch (error) { return { ok: false, error: error.message }; }
    });
    ipcMain.handle('countdowns:read', async event => {
      trusted(event);
      try { return await syncRepository.enqueue(async () => ({ ok: true, items: await countdownStore.read() })); }
      catch (error) { return { ok: false, error: error.message }; }
    });
    ipcMain.handle('countdowns:mutate', async (event, command) => {
      trusted(event);
      try { return await syncRepository.local(async () => ({ ok: true, items: await countdownStore.mutate(command) })); }
      catch (error) { return { ok: false, error: error.message }; }
    });
    const njuHandler = (name, action) => ipcMain.handle(name, async (event, ...args) => {
      trusted(event);
      try { return { ok: true, ...await (['nju:commit', 'nju:undo'].includes(name) ? syncRepository.local(() => action(...args)) : action(...args)) }; }
      catch (error) { return { ok: false, error: error.message }; }
    });
    njuHandler('nju:status', () => ({ state: njuImporter.publicState() }));
    njuHandler('nju:catalog', async () => ({ state: await njuImporter.readOrLogin() }));
    njuHandler('nju:preview', options => njuImporter.makePreview(options));
    njuHandler('nju:commit', token => njuImporter.commit(token));
    njuHandler('nju:undo', token => eventStore.undoCourseImport(token));
    njuHandler('nju:cancel', () => { njuImporter.cancel(); return {}; });
    const syncHandler = (name, action) => ipcMain.handle(name, async (event, input) => {
      trusted(event);
      try { await syncReady; return { ok: true, state: await action(input) }; }
      catch (error) { return { ok: false, error: error.message }; }
    });
    syncHandler('sync:status', () => cloudSync.publicState());
    syncHandler('sync:configure', input => cloudSync.configure(input));
    syncHandler('sync:now', () => cloudSync.sync());
    syncHandler('sync:resolve', input => cloudSync.resolve(input));
    ipcMain.on('sync:editing', (event, editing) => { trusted(event); syncEditing = editing === true; if (!syncEditing) cloudSync?.changed(); });
    ipcMain.on('sync:resume', event => { trusted(event); cloudSync?.resume(); });
    ipcMain.on('window:background', (event, color) => {
      trusted(event);
      if (typeof color === 'string' && /^#[0-9a-f]{6}$/i.test(color) && !mainWindow.isDestroyed()) {
        mainWindow.setBackgroundColor(color);
      }
    });
    ipcMain.on('window:icon', (event, png) => {
      trusted(event);
      if (mainWindow.isDestroyed() || typeof png !== 'string' || png.length > 200000 ||
          !/^data:image\/png;base64,[A-Za-z0-9+/]+=*$/.test(png)) return;
      const buffer = Buffer.from(png.slice('data:image/png;base64,'.length), 'base64');
      // 先限制 PNG 尺寸再解码；渲染进程只能提交固定大小的图标，不能访问任意路径。
      if (buffer.length < 33 || buffer.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a' ||
          buffer.toString('ascii', 12, 16) !== 'IHDR' ||
          buffer.readUInt32BE(16) !== 256 || buffer.readUInt32BE(20) !== 256) return;
      const icon = nativeImage.createFromBuffer(buffer);
      if (!icon.isEmpty()) mainWindow.setIcon(icon);
    });
    ipcMain.on('window:control', (event, action) => {
      trusted(event);
      if (action === 'minimize') mainWindow.minimize();
      if (action === 'maximize') {
        if (mainWindow.isMaximized()) mainWindow.unmaximize(); else mainWindow.maximize();
      }
      if (action === 'close') mainWindow.close();
    });
    createWindow();
    const settings = desktopSettings(dataDirectory, safeStorage);
    const sendSync = (channel, value) => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, value); };
    cloudSync = new WebDavSync({ repository: syncRepository, settings, request: request => settings.request(request),
      canSync: () => !syncEditing,
      onStatus: state => sendSync('sync:state', state), onData: () => sendSync('sync:data'),
    });
    syncRepository.onChange = () => cloudSync.changed();
    syncReady = syncRepository.enqueue(() => {}).then(() => cloudSync.start());
    syncReady.catch(() => {});
    mainWindow.on('focus', () => cloudSync.resume());
  });
  app.on('window-all-closed', () => app.quit());
}
