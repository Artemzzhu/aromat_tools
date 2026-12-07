const test = require('node:test')
const assert = require('node:assert/strict')
const { buyerPrefix, threeMonths, searchBuyer } = require('../ozon/buyer.cjs')
const { createOzonClient } = require('../ozon/api.cjs')

const now = Date.parse('2026-12-07T08:30:00Z')
const sku = '9007199254740993'
function posting(number, { status = 'delivered', substatus = 'posting_received', day = 5, products } = {}) {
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

test('three calendar months clamps to the last day of the target month', () => {
  assert.deepEqual(threeMonths(now), { since: '2026-09-07T08:30:00.000Z', to: '2026-12-07T08:30:00.000Z' })
  assert.equal(threeMonths(Date.parse('2026-05-31T12:01Z')).since, '2026-02-28T12:01:00.000Z')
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
      if (route === '/v4/posting/fbs/list') return Response.json(input.cursor ? {
        has_next: false,
        postings: [
          received,
          posting('0101034064-0545-1', { status: 'cancelled', day: 3 }),
          posting('0101034064-0544-2', { status: 'delivering', substatus: 'posting_on_way_to_pickup_point', day: 6 }),
          posting('01010340640-0000-1'),
          posting('101034064-0544-1')
        ]
      } : { has_next: true, cursor: 'next', postings: [received] })
      return Response.json({ items: [{ sku: 500, sources: [{ sku }], primary_image: ['https://ir.ozone.ru/s3/product.png'] }] })
    }
  })
  const results = await searchBuyer(client, '0101034064', { now, progress: (msg) => progress.push(msg) })
  assert.deepEqual(calls.map(([path]) => path), ['/v4/posting/fbs/list', '/v4/posting/fbs/list', '/v3/product/info/list'])
  assert.deepEqual(calls[0][1].filter, { ...threeMonths(now), integration_type_flow: ['ozon'] })
  assert.equal(calls[1][1].cursor, 'next')
  assert.deepEqual(calls[2][1], { sku: [sku] })
  assert.deepEqual(results.postings.map((item) => item.status), ['В пути в пункт выдачи', 'Получено', 'Отменено'])
  assert.equal(results.postings[0].orderNumber, '0101034064-0544')
  assert.equal(results.postings[1].products[0].image, 'https://ir.ozone.ru/s3/product.png')
  assert.equal(progress[1].matched, 3)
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
