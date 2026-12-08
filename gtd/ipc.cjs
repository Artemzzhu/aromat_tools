const { app, BrowserWindow, dialog, ipcMain, shell } = require('electron')
const path = require('node:path')
const fs = require('node:fs/promises')
const { COPYFILE_EXCL } = require('node:fs').constants
const { randomUUID } = require('node:crypto')
const { Worker } = require('node:worker_threads')

function normalizeProduct(item, existingId) {
  if (!item || !['name', 'sku', 'gtd'].every((key) => typeof item[key] === 'string')) {
    throw new Error('Некорректная запись товара в справочнике.')
  }
  const name = item.name.trim()
  const sku = item.sku.trim()
  if (!name || !sku) throw new Error('Заполните название и артикул.')
  return { id: existingId || randomUUID(), name, sku, gtd: item.gtd.trim() }
}

function registerGtd() {
  const directory = path.join(app.getPath('userData'), 'gtd')
  const catalogPath = path.join(directory, 'products.json')
  let mutations = Promise.resolve()
  const documents = new WeakMap()
  const fileOperations = new WeakMap()

  async function readProducts() {
    try {
      const products = JSON.parse(await fs.readFile(catalogPath, 'utf8'))
      if (!Array.isArray(products)) throw new Error('Некорректный справочник товаров.')
      return products
    } catch (error) {
      if (error.code === 'ENOENT') return []
      throw error
    }
  }

  function changeProducts(mutate) {
    const operation = mutations.then(async () => {
      const products = await readProducts()
      const result = mutate(products)
      await fs.mkdir(directory, { recursive: true })
      const temporary = path.join(directory, randomUUID() + '.tmp')
      try {
        await fs.writeFile(temporary, JSON.stringify(products, null, 2), { mode: 0o600 })
        await fs.rename(temporary, catalogPath)
      } finally {
        await fs.rm(temporary, { force: true }).catch(() => {})
      }
      return result ?? products
    })
    mutations = operation.catch(() => {})
    return operation
  }

  function getSession(sender) {
    if (sender.isDestroyed()) throw new Error('Окно приложения закрыто.')
    const existing = documents.get(sender)
    if (existing) return existing
    const worker = new Worker(path.join(__dirname, 'workbook-worker.cjs'))
    const waiting = new Map()
    let lastId = 0
    const session = {
      async run(action, input) {
        const id = ++lastId
        return new Promise((resolve, reject) => {
          waiting.set(id, { resolve, reject })
          try {
            worker.postMessage({ id, action, input })
          } catch (error) {
            waiting.delete(id)
            reject(error)
          }
        })
      },
    }
    function close() {
      if (documents.get(sender) === session) documents.delete(sender)
      sender.removeListener('destroyed', close)
      for (const { reject } of waiting.values()) reject(new Error('Обработка Excel прервана. Загрузите файл заново.'))
      waiting.clear()
      worker.terminate().catch(() => {})
    }
    worker.on('message', ({ id, result, error }) => {
      const request = waiting.get(id)
      if (!request) return
      waiting.delete(id)
      if (error) request.reject(new Error(error))
      else request.resolve(result)
    })
    worker.on('error', close)
    worker.on('exit', close)
    worker.unref()
    sender.once('destroyed', close)
    documents.set(sender, session)
    return session
  }

  function getDocument(sender) {
    const session = documents.get(sender)
    if (!session?.fileName) throw new Error('Сначала загрузите Excel-файл.')
    return session
  }

  function queueFileOperation(sender, run) {
    const operation = (fileOperations.get(sender) ?? Promise.resolve()).then(run)
    fileOperations.set(sender, operation.catch(() => {}))
    return operation
  }

  async function openFile(sender, options) {
    const owner = BrowserWindow.fromWebContents(sender)
    const result = owner ? await dialog.showOpenDialog(owner, options) : await dialog.showOpenDialog(options)
    return result.canceled ? '' : result.filePaths[0]
  }

  async function openExcel(sender, file) {
    const session = getSession(sender)
    const result = await session.run('open', { file, products: await readProducts() })
    session.fileName = result.fileName
    return result
  }

  const handle = (action, callback) => ipcMain.handle('gtd:' + action, callback)

  handle('list', () => readProducts())
  handle('save-product', (_event, item) => changeProducts((products) => {
    const product = normalizeProduct(item)
    const indexById = item.id ? products.findIndex(({ id }) => id === item.id) : -1
    const indexBySku = products.findIndex(({ sku }) => sku === product.sku)
    if (indexById >= 0 && indexBySku >= 0 && indexById !== indexBySku) {
      throw new Error('Этот артикул уже есть в справочнике.')
    }
    const index = indexById >= 0 ? indexById : indexBySku
    if (index < 0) products.push(product)
    else products[index] = { ...product, id: products[index].id }
  }))
  handle('delete-product', (_event, id) => changeProducts((products) => {
    const index = products.findIndex((product) => product.id === id)
    if (index >= 0) products.splice(index, 1)
  }))
  handle('import-products', async ({ sender }) => {
    const file = await openFile(sender, { title: 'Выберите data/products.json из GTD Filler',
      properties: ['openFile'], filters: [{ name: 'Справочник GTD Filler', extensions: ['json'] }] })
    if (!file) return null
    if ((await fs.stat(file)).size > 8 * 1024 * 1024) throw new Error('Файл справочника превышает 8 МБ.')
    let records
    try { records = JSON.parse((await fs.readFile(file, 'utf8')).replace(/^\uFEFF/, '')) } catch {
      throw new Error('Не удалось прочитать products.json.')
    }
    if (!Array.isArray(records)) throw new Error('Выберите справочник products.json из GTD Filler.')
    const imported = records.map((item) => normalizeProduct(item, typeof item?.id === 'string' && item.id ? item.id : undefined))
    return changeProducts((products) => {
      const ids = new Set(products.map(({ id }) => id))
      const skus = new Set(products.map(({ sku }) => sku))
      let added = 0
      for (const product of imported) {
        if (ids.has(product.id) || skus.has(product.sku)) continue
        products.push(product)
        ids.add(product.id)
        skus.add(product.sku)
        added++
      }
      return { products, added, skipped: imported.length - added }
    })
  })
  handle('open', async ({ sender }) => {
    const file = await openFile(sender, { title: 'Выберите Excel-файл', properties: ['openFile'],
      filters: [{ name: 'Excel', extensions: ['xlsx'] }] })
    return file ? queueFileOperation(sender, () => openExcel(sender, file)) : null
  })
  handle('open-path', ({ sender }, file) => queueFileOperation(sender, () => openExcel(sender, file)))
  handle('clear', ({ sender }) => queueFileOperation(sender, async () => {
    const session = documents.get(sender)
    if (!session) return
    await session.run('clear')
    session.fileName = undefined
  }))
  handle('reapply', ({ sender }) => queueFileOperation(sender, async () =>
    getDocument(sender).run('reapply', { products: await readProducts() })))
  handle('save-excel', ({ sender }) => queueFileOperation(sender, async () => {
    const document = getDocument(sender)
    const filename = path.parse(document.fileName).name + '_с_ГТД'
    const output = path.join(app.getPath('documents'), 'ГТД заполненные')
    await fs.mkdir(output, { recursive: true })
    let file = path.join(output, filename + '.xlsx')
    try {
      await fs.access(file)
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
      file = path.join(output, `${filename}_${stamp}_${randomUUID().slice(0, 8)}.xlsx`)
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
    const temp = path.join(output, randomUUID() + '.tmp')
    try {
      await document.run('save', { file: temp })
      await fs.copyFile(temp, file, COPYFILE_EXCL)
    } finally {
      await fs.rm(temp, { force: true }).catch(() => {})
    }
    shell.showItemInFolder(file)
    return file
  }))
}

module.exports = { registerGtd }
