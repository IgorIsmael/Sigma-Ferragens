const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('sigmaAPI', {
  loadDb: () => ipcRenderer.invoke('db:load'),
  saveDb: (data) => ipcRenderer.invoke('db:save', data),
  resetDb: () => ipcRenderer.invoke('db:reset'),
  exportCsv: (payload) => ipcRenderer.invoke('file:export-csv', payload),
  exportBackup: (data) => ipcRenderer.invoke('file:export-backup', data),
  importBackup: () => ipcRenderer.invoke('file:import-backup'),
  printPdf: (defaultName) => ipcRenderer.invoke('app:print-pdf', defaultName)
});
