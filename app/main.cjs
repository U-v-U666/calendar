const { app, BrowserWindow, ipcMain, Menu, nativeImage, nativeTheme, session } = require('electron');
const path = require('node:path');
const { mkdirSync } = require('node:fs');
const { pathToFileURL } = require('node:url');
const { TaskStore } = require('./store.cjs');
const { EventStore } = require('./event-store.cjs');
const { CountdownStore } = require('./countdown-store.cjs');
const { NjuImporter } = require('./nju-importer.cjs');

const dataDirectory = process.env.CALENDER_DATA_DIR || (app.isPackaged
  ? path.join(path.dirname(process.execPath), 'data')
  : path.join(__dirname, '..', '.local-data'));
mkdirSync(dataDirectory, { recursive: true });
app.setPath('userData', dataDirectory);
app.setName('Calender');
const store = new TaskStore(dataDirectory);
const eventStore = new EventStore(dataDirectory);
const countdownStore = new CountdownStore(dataDirectory);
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
    Promise.all([store.queue, eventStore.queue, countdownStore.queue]).finally(() => {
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
    ipcMain.handle('tasks:read', async event => {
      trusted(event);
      try { return { ok: true, tasks: await store.read(), categories: store.categories }; }
      catch (error) { return { ok: false, error: error.message }; }
    });
    ipcMain.handle('tasks:mutate', async (event, command) => {
      trusted(event);
      try { return { ok: true, tasks: await store.mutate(command), categories: store.categories }; }
      catch (error) { return { ok: false, error: error.message }; }
    });
    ipcMain.handle('events:read', async event => {
      trusted(event);
      try { return { ok: true, events: await eventStore.read(), categories: eventStore.categories }; }
      catch (error) { return { ok: false, error: error.message }; }
    });
    ipcMain.handle('events:mutate', async (event, command) => {
      trusted(event);
      try { return { ok: true, events: await eventStore.mutate(command), categories: eventStore.categories }; }
      catch (error) { return { ok: false, error: error.message }; }
    });
    ipcMain.handle('countdowns:read', async event => {
      trusted(event);
      try { return { ok: true, items: await countdownStore.read() }; }
      catch (error) { return { ok: false, error: error.message }; }
    });
    ipcMain.handle('countdowns:mutate', async (event, command) => {
      trusted(event);
      try { return { ok: true, items: await countdownStore.mutate(command) }; }
      catch (error) { return { ok: false, error: error.message }; }
    });
    const njuHandler = (name, action) => ipcMain.handle(name, async (event, ...args) => {
      trusted(event);
      try { return { ok: true, ...await action(...args) }; }
      catch (error) { return { ok: false, error: error.message }; }
    });
    njuHandler('nju:status', () => ({ state: njuImporter.publicState() }));
    njuHandler('nju:catalog', async () => ({ state: await njuImporter.readOrLogin() }));
    njuHandler('nju:preview', options => njuImporter.makePreview(options));
    njuHandler('nju:commit', token => njuImporter.commit(token));
    njuHandler('nju:undo', token => eventStore.undoCourseImport(token));
    njuHandler('nju:cancel', () => { njuImporter.cancel(); return {}; });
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
  });
  app.on('window-all-closed', () => app.quit());
}
