const { app, BrowserWindow } = require('electron');

app.setPath('userData', process.env.CALENDER_ICON_PROFILE);
app.whenReady().then(async () => {
  const window = new BrowserWindow({
    show: false,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  await window.loadURL('data:text/html;charset=utf-8,<!doctype html><title>Icon renderer</title>');
}).catch(error => { console.error(error); app.exit(1); });
app.on('window-all-closed', () => app.quit());
