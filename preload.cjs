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

contextBridge.exposeInMainWorld('marketApi', {
  accounts: () => ipcRenderer.invoke('market:accounts'),
  check: (data) => ipcRenderer.invoke('market:check', data),
  saveAccount: (data) => ipcRenderer.invoke('market:save-account', data),
  deleteAccount: (data) => ipcRenderer.invoke('market:delete-account', data),
  promos: (data) => ipcRenderer.invoke('market:promos', data),
  cached: (data) => ipcRenderer.invoke('market:cached', data),
  sync: (data) => ipcRenderer.invoke('market:sync', data),
  syncOzon: (data) => ipcRenderer.invoke('market:sync-ozon', data),
  sales: (data) => ipcRenderer.invoke('market:sales', data),
  searchOzon: (data) => ipcRenderer.invoke('market:search-ozon', data),
  link: (data) => ipcRenderer.invoke('market:link', data),
  details: (data) => ipcRenderer.invoke('market:details', data),
  profile: (data) => ipcRenderer.invoke('market:profile', data),
  forecast: (data) => ipcRenderer.invoke('market:forecast', data),
  limits: (data) => ipcRenderer.invoke('market:limits', data),
  export: (data) => ipcRenderer.invoke('market:export', data),
  dryRun: (data) => ipcRenderer.invoke('market:dry-run', data),
  applyParticipation: (data) => ipcRenderer.invoke('market:apply-participation', data),
  participationLog: (data) => ipcRenderer.invoke('market:participation-log', data),
  reports: (data) => ipcRenderer.invoke('market:reports', data),
  startReport: (data) => ipcRenderer.invoke('market:start-report', data),
  reportStatus: (data) => ipcRenderer.invoke('market:report-status', data),
  matchingRules: (data) => ipcRenderer.invoke('market:matching-rules', data),
  onProgress: (callback) => {
    ipcRenderer.on('market:progress', (_event, message) => callback(message))
  }
})

contextBridge.exposeInMainWorld('ozonBuyer', {
  search: (number) => ipcRenderer.invoke('ozon:buyer-search', number),
  list: () => ipcRenderer.invoke('ozon:buyer-list'),
  onProgress: (callback) => {
    ipcRenderer.on('ozon:buyer-progress', (_event, message) => callback(message))
  }
})

contextBridge.exposeInMainWorld('ozonLost', {
  load: (input) => ipcRenderer.invoke('ozon:lost-load', input),
  export: () => ipcRenderer.invoke('ozon:lost-export'),
  onProgress: (callback) => {
    ipcRenderer.on('ozon:lost-progress', (_event, message) => callback(message))
  }
})
