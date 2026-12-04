// Exposes setup helpers only to the app's own local pages (setup / offline screens), never to served pages.
const { contextBridge, ipcRenderer } = require('electron');

if (location.protocol === 'file:') {
  contextBridge.exposeInMainWorld('desktop', {
    info: () => ipcRenderer.invoke('setup:info'),
    discover: () => ipcRenderer.invoke('setup:discover'),
    test: (url) => ipcRenderer.invoke('setup:test', url),
    save: (cfg) => ipcRenderer.invoke('setup:save', cfg),
    retry: () => ipcRenderer.invoke('app:retry'),
    reconfigure: () => ipcRenderer.invoke('app:reconfigure'),
    rediscover: () => ipcRenderer.invoke('app:rediscover'),
  });
}
