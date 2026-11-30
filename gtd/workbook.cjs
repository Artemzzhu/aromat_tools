const path = require('node:path')

function normalizeSku(value) {
  return String(value ?? '').trim()
}

function normalizeHeader(value) {
  return String(value ?? '').trim().toLowerCase()
}

function isExcelPath(filePath) {
  return path.extname(filePath).toLowerCase() === '.xlsx'
}

function cellText(cell) {
  const value = cell?.value
  if (value == null) return ''
  if (typeof value === 'object') {
    if (Array.isArray(value.richText)) {
      return value.richText.map((part) => part.text ?? '').join('')
    }
    if ('text' in value) return String(value.text ?? '')
    if ('result' in value) return String(value.result ?? '')
    if ('hyperlink' in value) return String(value.text ?? value.hyperlink ?? '')
  }
  return String(value)
}

function findTargetSheet(workbook) {
  for (const worksheet of workbook.worksheets) {
    const lastHeaderCandidate = Math.min(worksheet.rowCount, 15)

    for (let rowNumber = 1; rowNumber <= lastHeaderCandidate; rowNumber += 1) {
      const row = worksheet.getRow(rowNumber)
      const headers = []
      row.eachCell({ includeEmpty: true }, (cell, columnNumber) => {
        headers[columnNumber] = normalizeHeader(cellText(cell))
      })

      const skuIndex = headers.findIndex((header) => header === 'артикул товара' || header === 'sku')
      const gtdIndex = headers.findIndex((header) => header === 'гтд')
      const nameIndex = headers.findIndex((header) => header === 'наименование товара' || header === 'название')

      if (skuIndex >= 0 && gtdIndex >= 0) {
        return { sheetName: worksheet.name, headerRowNumber: rowNumber, skuIndex, gtdIndex, nameIndex }
      }
    }
  }

  throw new Error('Не найден лист с колонками "Артикул товара" и "ГТД".')
}

function buildProductMap(products) {
  return new Map(
    products
      .filter((product) => normalizeSku(product.sku) && String(product.gtd ?? '').trim())
      .map((product) => [normalizeSku(product.sku), product])
  )
}

function applyProductsToWorkbook(document, products) {
  const { workbook, fileName, header, originals } = document
  const worksheet = workbook.getWorksheet(header.sheetName)
  const map = buildProductMap(products)
  const resultRows = []
  let filledCount = 0
  let missingCount = 0

  for (let rowNumber = header.headerRowNumber + 1; rowNumber <= worksheet.rowCount; rowNumber += 1) {
    const row = worksheet.getRow(rowNumber)
    const sku = normalizeSku(cellText(row.getCell(header.skuIndex)))
    if (!sku) continue

    const name = header.nameIndex >= 0 ? cellText(row.getCell(header.nameIndex)).trim() : ''
    const gtdCell = row.getCell(header.gtdIndex)
    if (!originals.has(rowNumber)) originals.set(rowNumber, gtdCell.value)
    gtdCell.value = originals.get(rowNumber)
    const currentGtd = cellText(gtdCell).trim()
    const product = map.get(sku)
    const nextGtd = product ? String(product.gtd).trim() : ''

    if (nextGtd) {
      gtdCell.value = nextGtd
      filledCount += 1
    } else {
      missingCount += 1
    }

    resultRows.push({
      rowNumber,
      name,
      sku,
      currentGtd,
      gtd: nextGtd,
      status: nextGtd ? 'filled' : 'missing',
    })
  }

  return {
    fileName: fileName,
    sheetName: header.sheetName,
    filledCount,
    missingCount,
    rows: resultRows,
  }
}

async function loadWorkbook(filePath) {
  if (typeof filePath !== 'string' || !isExcelPath(filePath)) throw new Error('Выберите Excel-файл .xlsx.')
  const ExcelJS = require('exceljs')
  const workbook = new ExcelJS.Workbook()
  await workbook.xlsx.readFile(filePath)
  return { workbook, fileName: path.basename(filePath), header: findTargetSheet(workbook), originals: new Map() }
}

module.exports = { loadWorkbook, applyProductsToWorkbook }
