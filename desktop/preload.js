const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('betterCloverKds', {
  shell: 'electron',
  playChime: () => ipcRenderer.invoke('kds-chime'),
  notifyTickets: (titles) => ipcRenderer.invoke('kds-notify', titles),
});
