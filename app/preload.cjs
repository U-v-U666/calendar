const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('calender', {
  syncStatus: () => ipcRenderer.invoke('sync:status'),
  syncConfigure: input => ipcRenderer.invoke('sync:configure', input),
  syncNow: () => ipcRenderer.invoke('sync:now'),
  syncResolve: input => ipcRenderer.invoke('sync:resolve', input),
  syncEditing: editing => ipcRenderer.send('sync:editing', editing),
  syncResume: () => ipcRenderer.send('sync:resume'),
  onSyncState: callback => { const fn = (_event, state) => callback(state); ipcRenderer.on('sync:state', fn); return () => ipcRenderer.removeListener('sync:state', fn); },
  onSyncData: callback => { const fn = () => callback(); ipcRenderer.on('sync:data', fn); return () => ipcRenderer.removeListener('sync:data', fn); },
  exportBackup: () => ipcRenderer.invoke('backup:export'),
  read: () => ipcRenderer.invoke('tasks:read'),
  mutate: command => ipcRenderer.invoke('tasks:mutate', command),
  readEvents: () => ipcRenderer.invoke('events:read'),
  mutateEvent: command => ipcRenderer.invoke('events:mutate', command),
  readCountdowns: () => ipcRenderer.invoke('countdowns:read'),
  onTouchpadPhase: callback => {
    ipcRenderer.on('touchpad:phase', (_event, phase) => callback(phase));
  },
  mutateCountdown: command => ipcRenderer.invoke('countdowns:mutate', command),
  njuStatus: () => ipcRenderer.invoke('nju:status'),
  njuCatalog: () => ipcRenderer.invoke('nju:catalog'),
  njuPreview: options => ipcRenderer.invoke('nju:preview', options),
  njuCommit: token => ipcRenderer.invoke('nju:commit', token),
  njuUndo: token => ipcRenderer.invoke('nju:undo', token),
  njuCancel: () => ipcRenderer.invoke('nju:cancel'),
  onNjuState: callback => {
    const listener = (_event, state) => callback(state);
    ipcRenderer.on('nju:state', listener);
    return () => ipcRenderer.removeListener('nju:state', listener);
  },
  control: action => ipcRenderer.send('window:control', action),
  setBackground: color => ipcRenderer.send('window:background', color),
  setIcon: png => ipcRenderer.send('window:icon', png),
});
