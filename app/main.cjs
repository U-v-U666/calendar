const { app, BrowserWindow, ipcMain, Menu, nativeTheme, session } = require('electron');
const path = require('node:path');
const { mkdirSync } = require('node:fs');
const { pathToFileURL } = require('node:url');
const { TaskStore } = require('./store.cjs');
const { EventStore } = require('./event-store.cjs');
const { NjuImporter } = require('./nju-importer.cjs');

const dataDirectory = process.env.CALENDER_DATA_DIR || (app.isPackaged
  ? path.join(path.dirname(process.execPath), 'data')
  : path.join(__dirname, '..', '.local-data'));
mkdirSync(dataDirectory, { recursive: true });
app.setPath('userData', dataDirectory);
app.setName('Calender');
const store = new TaskStore(dataDirectory);
const eventStore = new EventStore(dataDirectory);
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
    Promise.all([store.queue, eventStore.queue]).finally(() => {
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
