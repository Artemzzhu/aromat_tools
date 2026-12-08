const { parentPort } = require('node:worker_threads')
const { loadWorkbook, applyProductsToWorkbook } = require('./workbook.cjs')

let document
let queue = Promise.resolve()

async function execute(action, input) {
  if (action === 'open') {
    const next = await loadWorkbook(input.file)
    const result = applyProductsToWorkbook(next, input.products)
    document = next
    return result
  }
  if (action === 'clear') {
    document = undefined
    return
  }
  if (!document) throw new Error('Сначала загрузите Excel-файл.')
  if (action === 'reapply') return applyProductsToWorkbook(document, input.products)
  if (action === 'save') return document.workbook.xlsx.writeFile(input.file)
  throw new Error('Неизвестная операция с документом.')
}

parentPort.on('message', ({ id, action, input }) => {
  queue = queue.then(async () => {
    try {
      parentPort.postMessage({ id, result: await execute(action, input) })
    } catch (error) {
      parentPort.postMessage({ id, error: error.message })
    }
  })
})
