const { contextBridge, ipcRenderer, webUtils } = require('electron')

contextBridge.exposeInMainWorld('labelPrinting', {
  convertZdl: (input) => ipcRenderer.invoke('labels:convert-zdl', input),
  prepare: (input) => ipcRenderer.invoke('labels:prepare', input),
  printers: () => ipcRenderer.invoke('labels:printers'),
  printMarking: (job) => ipcRenderer.invoke('marking:print', job),
  submit: (job) => ipcRenderer.invoke('labels:submit', job)
})

contextBridge.exposeInMainWorld('ozonFbo', {
  settings: () => ipcRenderer.invoke('ozon:settings'),
  save: (input) => ipcRenderer.invoke('ozon:save', input),
  test: (input) => ipcRenderer.invoke('ozon:test', input),
  cached: (period) => ipcRenderer.invoke('ozon:cached', period),
  load: (input) => ipcRenderer.invoke('ozon:load', input),
  export: (period) => ipcRenderer.invoke('ozon:export', period),
  exportProduct: (input) => ipcRenderer.invoke('ozon:export-product', input),
  onProgress: (callback) => {
    ipcRenderer.on('ozon:progress', (_event, message) => callback(message))
  }
})

contextBridge.exposeInMainWorld('gtdApi', {
  listProducts: () => ipcRenderer.invoke('gtd:list'),
  importProducts: () => ipcRenderer.invoke('gtd:import-products'),
  saveProduct: (product) => ipcRenderer.invoke('gtd:save-product', product),
  deleteProduct: (id) => ipcRenderer.invoke('gtd:delete-product', id),
  openExcel: () => ipcRenderer.invoke('gtd:open'),
  getDroppedFilePath: (file) => webUtils.getPathForFile(file),
  openExcelPath: (file) => ipcRenderer.invoke('gtd:open-path', file),
  clearExcel: () => ipcRenderer.invoke('gtd:clear'),
  reapplyExcel: () => ipcRenderer.invoke('gtd:reapply'),
  saveExcel: () => ipcRenderer.invoke('gtd:save-excel')
})
