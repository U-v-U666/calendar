const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('calender', {
  read: () => ipcRenderer.invoke('tasks:read'),
  mutate: command => ipcRenderer.invoke('tasks:mutate', command),
  control: action => ipcRenderer.send('window:control', action),
});
