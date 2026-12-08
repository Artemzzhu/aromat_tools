const ExcelJS = require('exceljs')

function createLostWorkbook(report) {
  const workbook = new ExcelJS.Workbook()
  function sheet(title, columns) {
    const tab = workbook.addWorksheet(title, { views: [{ state: 'frozen', ySplit: 1 }] })
    tab.columns = columns.map(([header, width]) => ({ header, width }))
    tab.getRow(1).font = { bold: true }
    return tab
  }
  const overview = sheet('Товары', [['Схема', 10], ['Отправление', 23], ['Дата', 28], ['Артикул', 20], ['SKU', 20], ['Товар', 48],
    ['В отправлении', 18], ['Возврат подтверждён', 22], ['Подозрение, шт.', 19], ['Утрата подтверждена, шт.', 25],
    ['Требуют сверки, шт.', 22], ['Обоснование', 65], ['Причина отмены', 40], ['Передано в доставку', 24]])
  const returns = sheet('Возвраты', [['Схема', 10], ['Отправление', 23], ['SKU', 20], ['ID возврата', 20], ['Тип возврата', 22],
    ['Количество', 14], ['Статус', 32], ['Дата статуса', 27], ['Пункт возврата', 30], ['Статус компенсации', 32]])
  const finance = sheet('Начисления', [['Отправление', 23], ['SKU', 20], ['Тип начисления', 48], ['Дата', 26], ['Сумма', 17], ['Валюта', 12]])
  const notes = workbook.addWorksheet('Период и пропуски')
  notes.columns = [{ width: 38 }, { width: 45 }, { width: 60 }]
  notes.addRows([['Период', report.from, report.to], ['Порог задержки, дн.', report.delay],
    ['Подозрение, шт.', report.totals.suspected], ['Подтверждена утрата, шт.', report.totals.confirmed],
    ['Требуют сверки, шт.', report.totals.checks], ['Ошибки загрузки', report.issues.length]])
  for (const row of report.rows) {
    overview.addRow([row.scheme, row.posting, row.date, row.offerId, row.sku, row.name, row.sent, row.returned,
      row.suspected, row.confirmed, row.checks, row.reason, row.cancellation, row.handoff])
    for (const entry of row.returns) {
      returns.addRow([row.scheme, row.posting, row.sku, entry.id, entry.type, entry.product?.quantity,
        entry.status, entry.date, entry.place, entry.compensation])
    }
  }
  for (const item of report.finance) {
    const number = item.amount !== '' && Number(item.amount)
    finance.addRow([item.posting, item.sku, item.type, item.date, Number.isFinite(number) ? number : null, item.currency])
  }
  for (const issue of report.issues) notes.addRow([issue.stage, issue.scope, issue.reason])
  for (const tab of [overview, returns, finance]) {
    tab.autoFilter = { from: { row: 1, column: 1 }, to: { row: Math.max(1, tab.rowCount), column: tab.columnCount } }
  }
  return workbook
}

module.exports = { createLostWorkbook }
