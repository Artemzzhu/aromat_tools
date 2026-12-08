const test = require('node:test')
const assert = require('node:assert/strict')
const { loadLostItems, validateLostInput } = require('../ozon/lost.cjs')
const { createLostWorkbook } = require('../ozon/lost-export.cjs')

const input = validateLostInput({ from: '2026-10-01', to: '2026-11-30', delay: 14 })
const now = Date.parse('2026-12-08T12:00Z')
const sku = '9007199254740993'
const product = (quantity) => ({ sku, offer_id: '001', name: 'Чай', quantity })
const cancelled = (posting_number, units, options = {}) => ({
  posting_number, status: 'cancelled', in_process_at: '2026-11-01T10:00Z', products: [product(units)], ...options
})
const item = (id, posting_number, status, units, extra = {}) => ({
  id, posting_number, type: 'Cancellation', product: product(units),
  visual: { status: { sys_name: status }, change_moment: '2026-11-05T10:00Z' }, ...extra
})

function fixture({ failedLookup = false } = {}) {
  const returns = {
    FBS: [item('1', 'A', 'ReceivedBySeller', 1), item('2', 'A', 'ReturnedToOzon', 2, { source_id: '1' }),
      item('3', 'B', 'ArrivedAtReturnPlace', 2), item('4', 'C', 'MovingToSeller', 1, { type: 'FullReturn' })],
    FBO: [item('5', 'E', 'ReturnedToOzon', 2), item('6', 'H', 'MovingToOzon', 3)]
  }
  return { request: async (method, body) => {
    if (method === 'fbsPostings') return { has_next: false, postings: [
      cancelled('A', 3, { delivering_date: '2026-11-01T11:00Z' }),
      cancelled('B', 2, { delivering_date: '2026-11-01T11:00Z' }),
      cancelled('D', 1),
      cancelled('J', 1, { cancellation: { cancelled_after_ship: true } })
    ] }
    if (method === 'lostFboPostings') return { has_next: false, postings: [
      cancelled('E', 2), cancelled('F', 1), cancelled('G', 2, { cancellation: { cancel_reason: 'Товар утерян' } }),
      cancelled('I', 4, { cancellation: { cancel_reason: 'Товар не утерян' } })
    ] }
    if (method === 'lostReturns') {
      const { return_schema, posting_numbers } = body.filter
      if (failedLookup && return_schema === 'FBS' && posting_numbers) throw Object.assign(new Error(), { status: 429 })
      const rows = returns[return_schema]
      return { has_next: false, returns: posting_numbers ? rows.filter(({ posting_number }) => posting_numbers.includes(posting_number)) : rows }
    }
    if (method === 'lostAccrualTypes') {
      return { accrual_types: [{ id: 1, name: 'Компенсация за утрату' }, { id: 2, name: 'Логистика' }, { id: 3, name: 'Декомпенсация' }] }
    }
    if (method === 'lostAccrualPostings') return { posting_accruals: [{ posting_number: 'G', accruals: [
      { type_id: 1, sku, accrued: { amount: '123.45', currency: 'RUB' } },
      { type_id: 2, sku, accrued: { amount: '-5', currency: 'RUB' } },
      { type_id: 3, accrued: { amount: '-123.45', currency: 'RUB' } }
    ] }] }
    throw new Error('Unexpected request: ' + method)
  } }
}

test('FBS and FBO loss audit separates partial returns, pending pickups, suspected and confirmed losses', async () => {
  const report = await loadLostItems(fixture(), input, { now })
  const rows = new Map(report.rows.map((row) => [row.posting, row]))
  assert.equal(rows.get('A').returned, 2)
  assert.equal(rows.get('A').suspected, 1)
  assert.equal(rows.get('B').suspected, 0)
  assert.equal(rows.get('C').sent, null)
  assert.equal(rows.get('C').suspected, 1)
  assert.equal(rows.has('D'), false)
  assert.equal(rows.get('E').returned, 2)
  assert.equal(rows.get('F').checks, 1)
  assert.equal(rows.get('G').confirmed, 2)
  assert.equal(rows.get('H').suspected, 3)
  assert.equal(rows.get('I').confirmed, 0)
  assert.equal(rows.get('J').checks, 1)
  assert.equal(report.finance.length, 2)
  assert.equal(report.finance[0].sku, sku)
  assert.equal(report.finance[1].amount, '-123.45')
  assert.deepEqual(report.totals, { suspected: 5, confirmed: 2, checks: 6 })
  assert.deepEqual(report.issues, [])
})

test('incomplete return lookup does not classify the missing remainder as suspected loss', async () => {
  const report = await loadLostItems(fixture({ failedLookup: true }), input, { now })
  assert.equal(report.rows.find(({ posting }) => posting === 'A').suspected, 0)
  assert.equal(report.issues[0].reason, 'HTTP 429')
})

test('Excel exports distinct evidence and accruals with identifiers stored as text', async () => {
  const workbook = createLostWorkbook(await loadLostItems(fixture(), input, { now }))
  const data = workbook.getWorksheet('Товары')
  assert.equal(data.getCell('B2').value, 'G')
  assert.equal(data.getCell('D2').value, '001')
  assert.equal(data.getCell('E2').value, sku)
  assert.equal(data.getCell('J2').value, 2)
  assert.equal(workbook.getWorksheet('Начисления').getCell('E2').value, 123.45)
  assert.ok(workbook.getWorksheet('Период и пропуски'))
})
