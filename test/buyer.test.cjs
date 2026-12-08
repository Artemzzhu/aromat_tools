const test = require('node:test')
const assert = require('node:assert/strict')
const { buyerPrefix, searchBuyer } = require('../ozon/buyer.cjs')
const { createOzonClient } = require('../ozon/api.cjs')

const now = Date.parse('2026-12-07T08:30:00Z')
const sku = '9007199254740993'
function posting(number, { status = 'delivered', substatus = status === 'delivered' ? 'posting_received' : '', day = 5, products } = {}) {
  return {
    posting_number: number, order_number: number.split('-').slice(0, 2).join('-'),
    status, substatus, in_process_at: '2026-12-0' + day + 'T09:00:00Z',
    products: products ?? [{ sku, name: 'Чай', quantity: 2 }],
    customer: { name: 'Private', phone: 'secret' }
  }
}

test('buyer accepts a posting or a bare prefix and retains leading zeros', () => {
  for (const value of ['0101034064-0544-1', '0101034064', ' 0101034064-0544-1\n']) {
    assert.equal(buyerPrefix(value), '0101034064')
  }
  for (const value of ['0101034064-', '0101034064-no-1', 'a', 101034064]) assert.equal(buyerPrefix(value), '')
})

test('buyer search clamps a February 29 anniversary to the last day of the previous February', async () => {
  const result = await searchBuyer({ request: async () => ({ postings: [], has_next: false }) }, '001', {
    now: Date.parse('2024-02-29T12:01Z')
  })
  assert.equal(result.period.since, '2023-02-28T12:01:00.000Z')
})

test('FBS buyer history scans all pages, compares the whole prefix, and joins product photos by SKU', async () => {
  const calls = []
  const progress = []
  const received = posting('0101034064-0544-1')
  const client = createOzonClient({ clientId: '1', apiKey: 'fixture' }, {
    now: () => now, sleep: async () => {},
    fetch: async (target, options) => {
      const input = JSON.parse(options.body)
      const route = new URL(target).pathname
      calls.push([route, input])
      if (route === '/v4/posting/fbs/list') {
        if (input.filter.to !== '2026-12-07T08:30:00.000Z') {
          const old = '2026-03-07T08:30:00.000Z'
          return Response.json({ postings: input.filter.since < old && old <= input.filter.to
            ? [{ ...posting('0101034064-0545-1', { status: 'cancelled' }), in_process_at: old }] : [] })
        }
        return Response.json(input.cursor ? {
          has_next: false,
          postings: [
            received,
            posting('0101034064-0544-2', { status: 'delivering', substatus: 'posting_on_way_to_pickup_point', day: 6 }),
            posting('01010340640-0000-1'),
            posting('101034064-0544-1')
          ]
        } : { has_next: true, cursor: 'next', postings: [received] })
      }
      return Response.json({ items: [{ sku: 500, sources: [{ sku }], primary_image: ['https://ir.ozone.ru/s3/product.png'] }] })
    }
  })
  const results = await searchBuyer(client, '0101034064', { now, progress: (msg) => progress.push(msg) })
  const postingCalls = calls.filter(([path]) => path === '/v4/posting/fbs/list')
  assert.equal(postingCalls.length, 6)
  assert.equal(postingCalls[0][1].filter.to, '2026-12-07T08:30:00.000Z')
  assert.equal(postingCalls.at(-1)[1].filter.since, '2025-12-07T08:30:00.000Z')
  assert.deepEqual(postingCalls[0][1].filter.integration_type_flow, ['ozon'])
  assert.equal(postingCalls[1][1].cursor, 'next')
  assert.deepEqual(calls.at(-1), ['/v3/product/info/list', { sku: [sku] }])
  assert.deepEqual(results.postings.map((item) => item.status), ['В пути в пункт выдачи', 'Получено', 'Отменено'])
  assert.equal(results.postings[2].date, '2026-03-07T08:30:00.000Z')
  assert.equal(results.postings[0].orderNumber, '0101034064-0544')
  assert.equal(results.postings[1].products[0].image, 'https://ir.ozone.ru/s3/product.png')
  assert.equal(progress.filter(({ stage }) => stage === 'postings').at(-1).matched, 3)
  assert.equal(results.complete, true)
  assert.doesNotMatch(JSON.stringify(results), /customer|Private|secret/)
})

test('pagination and image failures are represented separately without discarding matching orders', async () => {
  const client = { request: async (method) => {
    if (method === 'productInfo') throw new Error('test')
    return { has_next: true, cursor: 'repeat', postings: [posting('0101034064-0544-1')] }
  } }
  const results = await searchBuyer(client, '0101034064', { now })
  assert.equal(results.complete, false)
  assert.equal(results.imageWarning, true)
  assert.equal(results.postings.length, 1)
})

test('buyer search distinguishes an empty result from a failed request', async () => {
  const empty = await searchBuyer({ request: async () => ({ has_next: false, postings: [] }) }, '0101034064', { now })
  assert.equal(empty.complete, true)
  assert.deepEqual(empty.postings, [])
  await assert.rejects(searchBuyer({ request: async () => { throw new Error('offline') } }, '0101034064', { now }), /offline/)
})

test('repeat buyers count unique orders and total received or cancelled product units across pages', async () => {
  const { listRepeatBuyers } = require('../ozon/buyer.cjs')
  const row = (number, status, cluster) => ({
    ...posting(number, { status }), financial_data: { cluster_from: 'Отправление', cluster_to: cluster }
  })
  const requests = []
  const result = await listRepeatBuyers({
    request: async (method, input) => {
      assert.equal(method, 'fbsPostings')
      requests.push(input)
      if (!input.cursor) return {
        has_next: true, cursor: 'next', postings: [
          { ...row('0101034064-0544-1', 'cancelled', 'Москва'), products: [{ quantity: 3 }, { quantity: 1 }] },
          row('0101034064-0544-2', 'delivered', 'Урал'),
          row('0101034064-0545-1', 'cancelled', 'Москва'),
          row('0101034064-0546-1', 'delivering', 'Урал'),
          { ...row('0101034064-0547-1', 'delivered', 'Урал'), substatus: 'posting_in_pickup_point' },
          row('0101034064-0548-1', 'delivered', 'Урал'),
          row('0101034064-0548-2', 'delivering', 'Урал'),
          row('0101034064-0550-1', 'cancelled_from_split_pending', 'Пропустить'),
          row('0101034065-0001-1', 'delivered', ''),
          row('0101034065-0002-1', 'delivered', ''),
          row('0101034066-0001-1', 'cancelled', ''),
          row('0101034067-0001-1', 'delivering', '')
        ]
      }
      return {
        has_next: false, postings: [
          row('0101034064-0545-1', 'cancelled', 'Москва'),
          ...[1, 2, 3, 4].map((n) => row('001-000' + n + '-1', 'delivered', ''))
        ]
      }
    }
  }, { now })
  assert.equal(result.complete, true)
  assert.deepEqual(result.rows, [
    { prefix: '0101034064', orders: 5, received: 4, cancelled: 6, clusters: ['Москва', 'Урал'] },
    { prefix: '001', orders: 4, received: 8, cancelled: 0, clusters: [] }
  ])
  assert.deepEqual(result.totals, { received: 16, cancelled: 8 })
  assert.equal(requests[0].filter.to, '2026-12-07T08:30:00.000Z')
  assert.equal(requests.at(-1).filter.since, '2025-12-07T08:30:00.000Z')
  assert.deepEqual(requests[0].with, { financial_data: true })
})

test('repeat-buyer report preserves a partial result and splits a year containing February 29', async () => {
  const { listRepeatBuyers } = require('../ozon/buyer.cjs')
  const ranges = []
  const result = await listRepeatBuyers({ request: async (_method, input) => {
    ranges.push(input.filter)
    if (ranges.length > 1) throw new Error('test failure')
    return { has_next: false, postings: [1, 2, 3].map((n) => posting('001-000' + n + '-1')) }
  } }, { now: Date.parse('2024-12-07T08:30Z') })
  assert.equal(ranges.length, 5)
  assert.equal(ranges[0].since, ranges[1].to)
  assert.equal(ranges.at(-1).since, '2023-12-07T08:30:00.000Z')
  assert.equal(result.rows[0].orders, 3)
  assert.equal(result.complete, false)
  assert.equal(result.interrupted, true)
})

test('annual FBS report recovers when financial fields are refused and retains all statuses', async () => {
  const { listRepeatBuyers } = require('../ozon/buyer.cjs')
  const requests = []
  const result = await listRepeatBuyers({
    request: async (_method, input) => {
      requests.push(input)
      const days = (Date.parse(input.filter.to) - Date.parse(input.filter.since)) / 86400000
      assert.ok(days > 0 && days <= 90)
      assert.equal(Object.hasOwn(input, 'sort_dir'), false)
      if (input.with) throw Object.assign(new Error('Data forbidden'), { status: 403 })
      if (requests.length === 2) return { postings: [1, 2, 3].map((n) => posting('001-000' + n + '-1', {
        status: n === 1 ? 'cancelled' : 'delivered'
      })) }
      return { has_next: false }
    }
  }, { now })
  assert.equal(requests.length, 6)
  assert.equal(result.complete, true)
  assert.equal(result.financialUnavailable, true)
  assert.deepEqual(result.rows, [{ prefix: '001', orders: 3, received: 4, cancelled: 2, clusters: [] }])
})

test('annual FBS search rejects unrecognized responses instead of claiming there are no orders', async () => {
  await assert.rejects(searchBuyer({
    request: async () => ({ result: { unexpected: true } })
  }, '001', { now }), { code: 'FBS_RESPONSE' })
})

test('annual totals include one-order buyers even when there are no repeat buyers', async () => {
  const { listRepeatBuyers } = require('../ozon/buyer.cjs')
  const result = await listRepeatBuyers({ request: async () => ({
    has_next: false, postings: [posting('001-001-1', { status: 'cancelled' }), posting('002-001-1')]
  }) }, { now })
  assert.deepEqual(result.rows, [])
  assert.deepEqual(result.totals, { received: 2, cancelled: 2 })
})

test('annual unit totals flag unknown quantities without assuming one unit per product row', async () => {
  const { listRepeatBuyers } = require('../ozon/buyer.cjs')
  const result = await listRepeatBuyers({ request: async () => ({
    has_next: false,
    postings: [
      posting('001-001-1', { status: 'cancelled', products: [{ quantity: 3 }, { name: 'Unknown quantity' }] }),
      posting('001-001-2', { status: 'delivering', products: [{ quantity: 5 }] }),
      posting('002-001-1', { products: [] })
    ]
  }) }, { now })
  assert.deepEqual(result.totals, { received: 0, cancelled: 3 })
  assert.equal(result.missingQuantities, true)
})

test('buyer search shares the annual cache across prefixes and retries an interrupted delta', async () => {
  const calls = []
  const latest = now + 120000
  let fail = false
  let delta = false
  const client = {
    request: async (method, input) => {
      calls.push({ method, input })
      if (method === 'productInfo') return { items: [] }
      if (!delta) return { has_next: false, postings: [posting('001-001-1'), posting('002-001-1')] }
      if (fail) throw new Error('offline')
      return { has_next: false, postings: [
        { ...posting('002-002-1'), in_process_at: new Date(latest - 500).toISOString() },
        posting('002-001-1')
      ] }
    }
  }
  assert.equal((await searchBuyer(client, '001', { now })).postings.length, 1)
  delta = true
  fail = true
  const partial = await searchBuyer(client, '002', { now: latest })
  assert.equal(partial.complete, false)
  assert.deepEqual(partial.postings.map(({ postingNumber }) => postingNumber), ['002-001-1'])
  fail = false
  const result = await searchBuyer(client, '002', { now: latest + 1000 })
  assert.equal(result.complete, true)
  assert.deepEqual(result.postings.map(({ postingNumber }) => postingNumber), ['002-002-1', '002-001-1'])
  const request = calls.at(-1).input
  assert.equal(request.filter.since, new Date(now - 60000).toISOString())
  assert.equal(request.filter.to, new Date(latest + 1000).toISOString())
  assert.equal(calls.filter(({ method }) => method === 'productInfo').length, 1)
})
