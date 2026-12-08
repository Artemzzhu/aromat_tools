const test = require('node:test')
const assert = require('node:assert/strict')
const { once } = require('node:events')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { Worker } = require('node:worker_threads')
const ExcelJS = require('exceljs')

test('GTD workbook worker opens, reapplies, saves and clears the document', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'aromat-gtd-worker-'))
  const worker = new Worker(require.resolve('../gtd/workbook-worker.cjs'))
  t.after(async () => {
    await worker.terminate()
    await fs.rm(directory, { recursive: true, force: true })
  })
  const file = path.join(directory, 'input.xlsx')
  const output = path.join(directory, 'output.xlsx')
  const workbook = new ExcelJS.Workbook()
  const sheet = workbook.addWorksheet('Товары')
  sheet.addRow(['Артикул товара', 'ГТД'])
  sheet.addRow(['001', 'исходный'])
  await workbook.xlsx.writeFile(file)
  let id = 0
  async function run(action, input) {
    const result = once(worker, 'message')
    worker.postMessage({ id: ++id, action, input })
    const [message] = await result
    assert.equal(message.id, id)
    return message
  }
  const open = await run('open', { file, products: [{ sku: '001', gtd: 'номер' }] })
  assert.equal(open.result.rows[0].gtd, 'номер')
  const reapply = await run('reapply', { products: [] })
  assert.equal(reapply.result.rows[0].currentGtd, 'исходный')
  assert.equal((await run('save', { file: output })).error, undefined)
  const saved = new ExcelJS.Workbook()
  await saved.xlsx.readFile(output)
  assert.equal(saved.getWorksheet('Товары').getCell('B2').value, 'исходный')
  await run('clear')
  assert.match((await run('save', { file: output })).error, /Сначала загрузите/)
})
