const ExcelJS = require('exceljs')
const { levels } = require('./analysis.cjs')
const money = (value) => value == null ? null : value / 100

async function writeMarketWorkbook(file, snapshot, promo) {
  const workbook = new ExcelJS.Workbook()
  const summary = workbook.addWorksheet('Экономика', { views: [{ state: 'frozen', ySplit: 1 }] })
  const scenarios = workbook.addWorksheet('Уровни акции', { views: [{ state: 'frozen', ySplit: 1 }] })
  const notes = workbook.addWorksheet('Источники')
  summary.addRow(['Артикул Маркета', 'Товар', 'SKU Маркета', 'Артикул Ozon', 'Цена, ₽', 'Себестоимость, ₽',
    'Источник себестоимости', 'Дата себестоимости', 'Остаток', 'Статус участия (API)', 'Прибыль без акции, ₽',
    'Безубыточная цена, ₽', 'Минимальная цена, ₽', 'Сценарий', 'Оценка', 'Сопоставление', 'Доставлено за 30 дней', 'Запас, дней'])
  scenarios.addRow(['Артикул Маркета', 'Уровень', 'Порог Маркета, ₽', 'Цена сценария, ₽',
    'Прибыль с единицы, ₽', 'Скидка, %', 'Маржа, %', 'Необходимый рост продаж, %', 'Проходит ограничения'])
  notes.addRows([['Акция', promo?.name], ['ID акции', promo?.id], ['Загрузка Маркета', snapshot.syncedAt],
    ['Загрузка Ozon', snapshot.ozonAt], ['Загрузка продаж', snapshot.salesAt], ...snapshot.warnings.map((message) => ['Предупреждение', message])])
  for (const row of snapshot.rows) {
    const { economics: profit } = row
    summary.addRow([row.offerId, row.name, String(row.sku ?? ''), row.ozonOffer, money(row.price), money(row.cost),
      row.costSource, row.costAt, row.stock, row.status, money(profit.base), money(profit.breakEven),
      money(profit.floor), profit.best?.title, profit.reason, row.matchStatus,
      row.sales?.windows[30]?.uncertain ? null : row.sales?.windows[30]?.delivered, row.sales?.stockDays])
    for (const level of profit.scenarios.filter(({ key }) => levels.some(([id]) => id === key))) {
      scenarios.addRow([row.offerId, level.title, money(level.threshold), money(level.promo), money(level.unit),
        level.discount, level.margin, level.requiredGrowth, level.eligible && !row.stale ? 'Да' : 'Нет'])
    }
  }
  for (const sheet of workbook.worksheets) {
    sheet.getRow(1).font = { bold: true }
    sheet.columns.forEach((column) => { column.width = 25 })
  }
  summary.getColumn(2).width = 55
  notes.getColumn(2).width = 65
  await workbook.xlsx.writeFile(file)
}

module.exports = { writeMarketWorkbook }
