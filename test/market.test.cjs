const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { createMarketClient } = require('../market/api.cjs')
const { createMarketStore } = require('../market/store.cjs')
const { loadOzonCatalog } = require('../market/ozon-catalog.cjs')
const { barcode, matchProduct, signature, economics } = require('../market/analysis.cjs')
const { buildRows, normalizeSnapshot, updateOzon, key } = require('../market/data.cjs')
const { previewActions } = require('../market/dry-run.cjs')
const { writeMarketWorkbook } = require('../market/workbook.cjs')
const ExcelJS = require('exceljs')

const sample = { offerId: '0001', name: 'Чай Tarlton черный листовой Pekoe 250 г', barcodes: ['4603224137994'] }
const ozon = { ...sample, id: '765', offerId: 'SKU-O', cost: '340.22' }
const thresholds = { lightBestLevel: 50000, bestLevel: 49000, superBestLevel: 48000, topBestLevel: 47000 }
const limits = { unit: 0, margin: 0, discount: 100, stock: 5 }
const profile = { rate: 1000, fixed: 1000 }
const row = { ...sample, price: 50000, cost: 30000, stock: 20, thresholds, status: 'NOT_PARTICIPATING',
  promoPrice: null, maxPromoPrice: 50000 }
const json = (body, status = 200) => Response.json(body, { status })

test('Market authenticates by header, paginates campaigns and uses documented promo request', async () => {
  const calls = []
  const api = createMarketClient('test-token', { fetch: async (target, options) => {
    const url = new URL(target)
    calls.push({ url, options })
    assert.equal(url.origin, 'https://api.partner.market.yandex.ru')
    assert.equal(options.headers['Api-Key'], 'test-token')
    assert.equal(options.redirect, 'error')
    if (url.pathname === '/v2/auth/token') return json({ status: 'OK', result: { apiKey: { authScopes: ['ALL_METHODS'] } } })
    if (url.pathname === '/v2/campaigns') return url.searchParams.has('pageToken')
      ? json({ campaigns: [{ id: 2 }] }) : json({ campaigns: [{ id: 1 }], paging: { nextPageToken: 'next' } })
    return json({ status: 'OK', result: { offers: [{ offerId: '0001' }] } })
  } })
  assert.deepEqual(await api.scopes(), ['ALL_METHODS'])
  assert.deepEqual(await api.campaigns(), [{ id: 1 }, { id: 2 }])
  assert.deepEqual(await api.offers(7, 'promo-1'), [{ offerId: '0001' }])
  assert.equal(calls.at(-1).url.pathname, '/v2/businesses/7/promos/offers')
  assert.deepEqual(JSON.parse(calls.at(-1).options.body), { promoId: 'promo-1' })
})

test('Market retries 429 and returns a sanitized permission error', async () => {
  let tries = 0
  const waits = []
  const api = createMarketClient('secret', { wait: async (ms) => waits.push(ms), fetch: async () => {
    if (++tries === 1) return new Response('secret', { status: 429, headers: { 'Retry-After': '4' } })
    return json({ errors: [{ message: 'secret' }] }, 403)
  } })
  await assert.rejects(api.campaigns(), { message: 'Яндекс Маркет отклонил запрос. Проверьте токен и его права.' })
  assert.deepEqual(waits, [4000])
})

test('Market refuses cyclic pagination', async () => {
  const api = createMarketClient('test', { fetch: async () =>
    json({ campaigns: [], paging: { nextPageToken: 'next' } }) })
  await assert.rejects(api.campaigns(), /Пагинация/)
})

test('Account tokens require encrypted storage and never enter the catalog file', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'aromat-market-test-'))
  t.after(() => fs.rm(directory, { recursive: true, force: true }))
  const access = { isEncryptionAvailable: () => true, getSelectedStorageBackend: () => 'test',
    encryptString: (value) => Buffer.from([...Buffer.from(value)].map((byte) => byte ^ 0x55)),
    decryptString: (buffer) => Buffer.from([...buffer].map((byte) => byte ^ 0x55)).toString() }
  const store = createMarketStore(directory, access)
  await store.saveAccounts([{ name: 'Shop', token: 'test-secret-token' }])
  await store.saveData({ rows: [sample] })
  assert.equal((await store.accounts())[0].token, 'test-secret-token')
  for (const file of await fs.readdir(directory)) assert.equal((await fs.readFile(path.join(directory, file))).includes('test-secret-token'), false)
  const unsafe = createMarketStore(directory, { ...access, getSelectedStorageBackend: () => 'basic_text' })
  await assert.rejects(unsafe.accounts(), /Безопасное хранилище/)
})

test('Ozon loads only net_price as cost and follows its cursors', async () => {
  const calls = []
  const catalog = await loadOzonCatalog({ request: async (method, body) => {
    calls.push([method, body])
    if (method === 'productList') return { result: { items: [{ product_id: body.last_id ? 2 : 1 }],
      last_id: body.last_id ? '' : 'next', total_items: 2 } }
    if (method === 'productPrices') return { items: [
      { product_id: 1, price: { currency_code: 'RUB', net_price: '340.22', price: '808.01' } },
      { product_id: 2, price: { currency_code: 'RUB', price: '808.01' } }], total: 2 }
    if (method === 'productAttributes') return { result: [], total: 0 }
    return { items: [{ id: 1, sku: 45, barcodes: [], price: '900', currency_code: 'RUB' }, { id: 2, sku: 46 }] }
  } })
  assert.deepEqual(catalog.map(({ cost }) => cost ?? null), ['340.22', null])
  assert.deepEqual(calls.map(([method]) => method), ['productList', 'productList', 'productPrices', 'productAttributes', 'productInfo'])
})

test('Matching detects conflicting weight or pack even when the barcode matches', () => {
  assert.ok(barcode('4603224137994'))
  assert.equal(barcode('4603224137995'), null)
  assert.equal(matchProduct(sample, [ozon]).product.id, ozon.id)
  for (const name of ['Чай Tarlton черный листовой Pekoe 500 г', 'Набор из 2 Чай Tarlton черный листовой Pekoe 250 г']) {
    assert.equal(matchProduct({ ...sample, name }, [ozon]).product, undefined)
  }
  assert.equal(matchProduct(sample, [ozon, { ...ozon, id: 'other' }]).product, undefined)
})

test('Confirmed match survives a reordered name and is rechecked when characteristics change', () => {
  const link = { ozonId: ozon.id, marketSignature: signature(sample), ozonSignature: signature(ozon) }
  assert.equal(matchProduct({ ...sample, name: 'Pekoe 250 г Tarlton листовой черный чай' }, [ozon], link).product.id, ozon.id)
  assert.equal(matchProduct(sample, [{ ...ozon, name: 'Чай Tarlton черный листовой Pekoe 150 г' }], link).product, undefined)
})

test('Recommendations compare all four levels, preserving current price if its threshold allows', () => {
  const result = economics(row, profile, limits)
  assert.deepEqual(result.scenarios.map(({ unit }) => unit), [14000, 13100, 12200, 11300])
  assert.equal(result.best.promo, row.price)
  assert.equal(result.best.key, 'lightBestLevel')
  assert.equal(result.breakEven, 34445)
  assert.equal(result.scenarios[0].requiredGrowth, 0)
})

test('Losses, missing costs, stale costs, missing thresholds and low stocks never yield eligibility', () => {
  for (const input of [{ cost: null }, { cost: 0 }, { stale: true }, { thresholds: {} }, { stock: 0 }, { stock: null }, { cost: 70000 }]) {
    const result = economics({ ...row, ...input }, profile, limits)
    assert.equal(result.best, null)
    assert.ok(result.scenarios.every(({ eligible }) => !eligible))
  }
  assert.equal(economics(row, null, limits).scenarios[0].requiredGrowth, null)
  assert.equal(economics({ ...row, thresholds: { topBestLevel: 47000 } }, profile, limits).best.key, 'topBestLevel')
})

test('Snapshots deduplicate offers and warehouses and count only available inventory', () => {
  const stock = { warehouseId: 10, offers: [{ offerId: sample.offerId, stocks: [{ type: 'FIT', count: 15 }, { type: 'AVAILABLE', count: 12 }] }] }
  const snapshot = normalizeSnapshot({
    catalog: [{ offer: sample, mapping: { marketSku: 500 } }], prices: [{ offerId: sample.offerId, price: { currencyId: 'RUR', value: 500 } }],
    stocks: [stock, stock, { ...stock, warehouseId: 11 }], warnings: [], syncedAt: '2026-12-01',
    offers: [1, 2].map(() => ({ offerId: sample.offerId, params: { discountParams: { bestPriceLevels: { lightBestLevel: 500 } } } }))
  })
  assert.equal(snapshot.rows.length, 1)
  assert.equal(snapshot.rows[0].stock, 24)
  assert.equal(snapshot.rows[0].price, 50000)
  assert.equal(snapshot.rows[0].thresholds.lightBestLevel, 50000)
})

test('Updated Ozon cost records changes once and manual cost overrides the linked cost', () => {
  const state = {}
  updateOzon(state, 'a', [ozon])
  updateOzon(state, 'a', [ozon])
  updateOzon(state, 'a', [{ ...ozon, cost: '341.22' }])
  assert.deepEqual(state.costHistory.map(({ before, after }) => [before, after]), [[null, 34022], [34022, 34122]])
  const scope = { account: 'a', business: 'b', shop: 'c' }
  const snapshot = { rows: [row] }
  assert.equal(buildRows(state, scope, snapshot)[0].cost, 34122)
  state.manual = { [key('a', 'b', sample.offerId)]: { cost: 40000, changedAt: '2026-12-03' } }
  assert.equal(buildRows(state, scope, snapshot)[0].costSource, 'Вручную')
  assert.equal(buildRows(state, scope, snapshot)[0].cost, 40000)
})

test('Dry run excludes automatically participating and changed offers', () => {
  const current = { ...row, economics: economics(row, profile, limits) }
  assert.equal(previewActions([row], [current], [row.offerId, row.offerId]).length, 1)
  assert.equal(previewActions([row], [current], [row.offerId])[0].price, 50000)
  const changed = { ...current, thresholds: { ...thresholds, lightBestLevel: 48500 } }
  assert.match(previewActions([row], [changed], [row.offerId])[0].reason, /изменились/)
  const auto = { ...current, status: 'AUTO' }
  assert.match(previewActions([row], [auto], [row.offerId])[0].reason, /автоматически/)
})

test('Excel export preserves leading zeros in offers and numeric values in money columns', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'aromat-market-export-'))
  t.after(() => fs.rm(directory, { recursive: true, force: true }))
  const file = path.join(directory, 'market.xlsx')
  await writeMarketWorkbook(file, { rows: [{ ...row, economics: economics(row, profile, limits) }], warnings: [] }, { id: 'promo' })
  const wb = new ExcelJS.Workbook()
  await wb.xlsx.readFile(file)
  assert.equal(wb.getWorksheet('Экономика').getCell('A2').value, '0001')
  assert.equal(wb.getWorksheet('Экономика').getCell('E2').value, 500)
  assert.equal(wb.getWorksheet('Уровни акции').rowCount, 5)
})

test('Market report endpoints request the XLSX format and poll by report ID', async () => {
  const { reportPeriod, downloadReport } = require('../market/reports.cjs')
  assert.equal(reportPeriod('2026-02-29', '2026-03-01'), false)
  assert.equal(reportPeriod('2026-01-01', '2026-12-31'), true)
  assert.equal(reportPeriod('2026-01-01', '2027-01-01'), false)
  const calls = []
  const api = createMarketClient('test', { fetch: async (target, options) => {
    calls.push([new URL(target), options])
    return json({ status: 'OK', result: { reportId: 'ref', status: 'DONE' } })
  } })
  await api.generateReport('services', { businessId: 7, campaignIds: [9], dateFrom: '2026-09-01', dateTo: '2026-10-01' })
  await api.reportInfo('ref')
  assert.equal(calls[0][0].pathname, '/v2/reports/united-marketplace-services/generate')
  assert.equal(calls[0][0].searchParams.get('format'), 'FILE')
  assert.equal(calls[1][0].pathname, '/v2/reports/info/ref')
  let fetched = false
  await assert.rejects(downloadReport('https://yandex.ru.example.org/report.xlsx', '/tmp/aromat-disallowed.xlsx', async () => { fetched = true }))
  assert.equal(fetched, false)
})

test('Market IPC connects, links catalog costs, synchronizes, polls and dry-runs without changing marketplace data', async (t) => {
  const { createRequire } = require('node:module')
  const vm = require('node:vm')
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'aromat-market-ipc-'))
  t.after(() => fs.rm(root, { force: true, recursive: true }))
  const modulePath = require.resolve('../market/ipc.cjs')
  const load = createRequire(modulePath)
  const module = { exports: {} }
  const handlers = new Map()
  const token = 'fixture-market-token'
  const deadline = new Date(Date.now() + 86400000 * 10).toISOString()
  const mock = {
    scopes: async () => ['ALL_METHODS'],
    campaigns: async () => [{ id: 8, domain: 'Магазин', business: { id: 7 }, placementType: 'FBY' }],
    promos: async () => [{ id: 'hit', name: 'Бестселлеры', period: { dateTimeTo: deadline },
      bestsellerInfo: { bestseller: true, entryDeadline: deadline } }],
    offerMappings: async () => [{ offer: sample }],
    offers: async () => [{ offerId: sample.offerId, status: 'NOT_PARTICIPATING', params: { discountParams: {
      maxPromoPrice: 500, bestPriceLevels: { lightBestLevel: 500 }
    } } }],
    prices: async () => [{ offerId: sample.offerId, price: { value: 500, currencyId: 'RUR' } }],
    stocks: async () => [{ warehouseId: 5, offers: [{ offerId: sample.offerId, stocks: [{ type: 'AVAILABLE', count: 10 }] }] }],
    generateReport: async (kind, body) => {
      assert.equal(kind, 'orders')
      assert.equal(body.campaignIds[0], 8)
      return { reportId: 'report1' }
    },
    reportInfo: async () => ({ status: 'DONE', file: 'https://storage.yandexcloud.net/test/report.xlsx?signature=private' })
  }
  vm.runInNewContext(await fs.readFile(modulePath, 'utf8'), {
    module, setInterval: () => ({ unref() {} }),
    require(name) {
      if (name === 'electron') return {
        app: { getPath: () => root },
        ipcMain: { handle: (channel, handler) => handlers.set(channel, handler) },
        safeStorage: {
          isEncryptionAvailable: () => true,
          encryptString: (value) => Buffer.from(value).reverse(),
          decryptString: (bytes) => Buffer.from(bytes).reverse().toString()
        }
      }
      if (name === './api.cjs') return { createMarketClient: (key) => { assert.equal(key, token); return mock } }
      return load(name)
    }
  })
  module.exports.registerMarket({ readCatalog: async () => ({ clientId: '99', products: [ozon] }) })
  async function call(channel, input) {
    const result = await handlers.get('market:' + channel)({ sender: { isDestroyed: () => false, send() {} } }, input)
    assert.equal(result.ok, true, result.error)
    assert.doesNotMatch(JSON.stringify(result), /fixture-market-token|signature=private/)
    return result.data
  }
  const account = await call('save-account', { name: 'Кабинет', token })
  const scope = { account: account.id, shop: '8', promo: 'hit' }
  const promos = await call('promos', { ...scope, refresh: true })
  assert.equal(promos[0].deadline, deadline)
  await call('sync-ozon', scope)
  await call('sync', scope)
  await call('profile', { ...scope, offerId: sample.offerId, rate: '10', fixed: '15' })
  const synced = await call('sync', scope)
  assert.equal(synced.rows.length, 1)
  assert.equal(synced.rows[0].cost, 34022)
  assert.equal(synced.rows[0].economics.best.promo, 50000)
  const preview = await call('dry-run', { ...scope, offerIds: [sample.offerId] })
  assert.equal(preview.rows[0].level, 'Лайт')
  assert.equal(preview.rows[0].ready, false)
  const report = await call('start-report', { ...scope, kind: 'orders', from: '2026-10-01', to: '2026-11-30' })
  assert.equal((await call('report-status', { ...scope, id: report.id })).status, 'DONE')
  const local = JSON.parse(await fs.readFile(path.join(root, 'market', 'data.json'), 'utf8'))
  assert.equal(Object.values(local.snapshots).length, 1)
  assert.equal(Object.values(local.history)[0].length, 1)
  assert.equal(local.dryRuns.length, 1)
  assert.doesNotMatch(JSON.stringify(local), /fixture-market-token|signature=private/)
})

test('Sales loads nonoverlapping 30-day windows, deduplicates orders and handles partial returns', async () => {
  const { orderPeriods, loadSales, salesFor, estimateScenario } = require('../market/sales.cjs')
  const now = Date.parse('2026-12-03T08:00:00Z')
  const ranges = orderPeriods(91, now)
  assert.equal(ranges.length, 4)
  assert.equal(ranges[0].to, ranges[1].from)
  assert.equal(ranges.at(-1).to, '2026-12-03')
  const scope = { shop: '8', business: '7' }
  const fixture = { orderId: 31, campaignId: 8, fake: false, creationDate: '2026-11-30T12:00:00+03:00',
    status: 'PARTIALLY_RETURNED', items: [{ offerId: '0001', count: 10,
      itemStatuses: [{ status: 'DELIVERED_TO_BUYER', count: 7 }, { status: 'RETURNED', count: 3 }] }] }
  const sales = await loadSales({ orders: async (business, shop) => {
    assert.equal(business, '7')
    assert.equal(shop, '8')
    return [fixture, { ...fixture, orderId: 32, fake: true }, { ...fixture, orderId: 33, campaignId: 12 }]
  } }, scope, 90, () => {}, now)
  assert.equal(JSON.stringify(sales).includes('orderId'), false)
  const result = salesFor(sales, '0001', 10)
  assert.deepEqual(result.windows[30], { delivered: 7, returned: 3, cancelled: 0, ordered: 10, uncertain: 0 })
  assert.equal(salesFor(sales, 'unlisted', 10).windows[30].delivered, 0)
  assert.equal(estimateScenario(result, 10, 1000, 900, 70).quantity, 10)
  assert.equal(estimateScenario(result, 10, 1000, 900, 70).required, 8)
  assert.equal(estimateScenario(salesFor(sales, 'unlisted', 10), 10, 1000, 900, 70), null)
})

test('Unresolved partial returns suppress projections instead of counting every unit as a sale', async () => {
  const { loadSales, salesFor, estimateScenario } = require('../market/sales.cjs')
  const now = Date.parse('2026-12-03T08:00:00Z')
  const data = await loadSales({ orders: async () => [{ orderId: 1, campaignId: 8, creationDate: '2026-12-01',
    status: 'PARTIALLY_RETURNED', items: [{ offerId: 'x', count: 3 }] }] }, { shop: '8' }, 90, () => {}, now)
  const sale = salesFor(data, 'x', 30)
  assert.equal(sale.windows[30].uncertain, 3)
  assert.equal(estimateScenario(sale, 30, 1000, 900, 20), null)
})

test('Manual apply preserves the existing crossed price and verifies each response before reporting success', async () => {
  const { applyParticipation, unchangedPlan } = require('../market/participation.cjs')
  const rows = ['a', 'b', 'c'].map((offerId) => ({
    ...row, offerId, crossedPrice: 60000, economics: economics(row, profile, limits)
  }))
  const ids = rows.map(({ offerId }) => offerId)
  const plan = previewActions(rows, rows, ids)
  assert.ok(plan.every(({ ready }) => ready))
  assert.equal(unchangedPlan(plan, plan), true)
  assert.equal(unchangedPlan(plan, [{ ...plan[0], price: 49000 }, ...plan.slice(1)]), false)
  const result = await applyParticipation({
    updateParticipation: async (scope, promo, offers) => {
      assert.equal(scope, '7')
      assert.equal(promo, 'action')
      assert.deepEqual(offers.map(({ params }) => params.discountParams),
        [{ price: 600, promoPrice: 500 }, { price: 600, promoPrice: 500 }, { price: 600, promoPrice: 500 }])
      return { rejectedOffers: [{ offerId: 'b', reason: 'MAX_PROMO_PRICE_EXCEEDED' }],
        warningOffers: [{ offerId: 'a', warnings: ['PROMO_CHECK'] }] }
    },
    offers: async () => [{ offerId: 'a', status: 'MANUAL', params: { discountParams: { promoPrice: 500 } } }]
  }, { business: '7' }, 'action', 'upsert', plan)
  assert.deepEqual(result.map(({ status }) => status), ['Подтверждено Маркетом', 'Маркет отклонил', 'Результат не подтверждён'])
  assert.deepEqual(result[0].warnings, ['PROMO_CHECK'])
})

test('Participation request with an uncertain outcome is not retried and is verified against Market', async () => {
  const { applyParticipation } = require('../market/participation.cjs')
  let writes = 0
  let reads = 0
  const result = await applyParticipation({
    deleteParticipation: async () => { writes++; throw new Error('test timeout') },
    offers: async () => { reads++; return [{ offerId: 'a', status: 'NOT_PARTICIPATING' }] }
  }, { business: '7' }, 'action', 'remove', [{ offerId: 'a', ready: true }])
  assert.equal(writes, 1)
  assert.equal(reads, 1)
  assert.equal(result[0].status, 'Подтверждено Маркетом')
})

test('Market transport does not retry potentially applied participation writes', async () => {
  let calls = 0
  const client = createMarketClient('test', { wait: async () => {}, fetch: async (_url, options) => {
    calls++
    assert.deepEqual(JSON.parse(options.body), { promoId: 'id', offerIds: ['a'], deleteAllOffers: false })
    return new Response(null, { status: 503 })
  } })
  await assert.rejects(client.deleteParticipation('7', 'id', ['a']), /503/)
  assert.equal(calls, 1)
})
