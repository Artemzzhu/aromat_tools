const maximumPages = 10000
const pageSize = 100
const searchSessions = new WeakMap()
const refreshOverlap = 60000

function buyerPrefix(value) {
  const match = typeof value === 'string' && /^(\d{1,32})(?:-\d{1,20}-\d{1,12})?$/.exec(value.trim())
  return match ? match[1] : ''
}

function annualPeriod(now) {
  const end = new Date(now)
  const start = new Date(now)
  const originalDay = start.getUTCDate()
  start.setUTCDate(1)
  start.setUTCMonth(start.getUTCMonth() - 12)
  const lastDay = new Date(start)
  lastDay.setUTCMonth(lastDay.getUTCMonth() + 1, 0)
  start.setUTCDate(Math.min(originalDay, lastDay.getUTCDate()))
  return { since: start.toISOString(), to: end.toISOString() }
}

const states = {
  awaiting_registration: 'Ожидает регистрации',
  awaiting_verification: 'Создано',
  acceptance_in_progress: 'Идёт приёмка',
  awaiting_approve: 'Ожидает подтверждения',
  awaiting_packaging: 'Ожидает упаковки',
  awaiting_deliver: 'Ожидает отгрузки',
  arbitration: 'Арбитраж',
  client_arbitration: 'Арбитраж доставки',
  delivering: 'В пути',
  driver_pickup: 'У водителя',
  delivered: 'Доставлено',
  cancelled: 'Отменено',
  cancelled_from_split_pending: 'Отменено при разделении',
  not_accepted: 'Не принято в сортировочном центре',
  sent_by_seller: 'Отправлено продавцом'
}
const deliveryDetails = {
  posting_in_pickup_point: 'В пункте выдачи',
  posting_conditionally_delivered: 'Условно доставлено',
  posting_on_way_to_pickup_point: 'В пути в пункт выдачи',
  posting_received: 'Получено',
  posting_delivered: 'Доставлено'
}

const lookup = (dictionary, key) => Object.hasOwn(dictionary, key) ? dictionary[key] : undefined

function statusLabel(status, substatus) {
  if (status === 'cancelled' || status === 'cancelled_from_split_pending') return states[status]
  return lookup(deliveryDetails, substatus) ?? lookup(states, status) ??
    (/^[a-z0-9_]{1,60}$/.test(status ?? '') ? status : 'Статус неизвестен')
}

const asSku = (value) => /^\d{1,20}$/.test(String(value ?? '')) ? String(value) : ''

function imageUrl(value) {
  if (typeof value !== 'string') return ''
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && !url.username && !url.password && !url.port &&
      url.hostname.endsWith('.ozone.ru') ? url.href : ''
  } catch {
    return ''
  }
}

function postingDetails(posting) {
  const orderNumber = typeof posting.order_number === 'string' ? posting.order_number : ''
  const date = Number.isFinite(Date.parse(posting.in_process_at)) ? posting.in_process_at : ''
  return {
    orderNumber, postingNumber: posting.posting_number, date,
    status: statusLabel(posting.status, posting.substatus),
    products: (Array.isArray(posting.products) ? posting.products : []).filter(Boolean).map((product) => ({
      sku: asSku(product.sku),
      name: typeof product.name === 'string' ? product.name : '',
      quantity: typeof product.quantity === 'number' && product.quantity > 0 ? product.quantity : null
    }))
  }
}

async function attachImages(client, postings, progress, pictures) {
  const skus = [...new Set(postings.flatMap(({ products }) => products.map(({ sku }) => sku).filter((sku) => sku && !pictures.has(sku))))]
  if (skus.length) progress({ stage: 'images' })
  let failed = false
  for (let offset = 0; offset < skus.length; offset += 100) {
    try {
      const result = await client.request('productInfo', { sku: skus.slice(offset, offset + 100) })
      if (!Array.isArray(result?.items)) throw new Error('Invalid product response')
      for (const sku of skus.slice(offset, offset + 100)) pictures.set(sku, '')
      for (const product of result.items) {
        const image = [...(product.primary_image ?? []), ...(product.images ?? [])].map(imageUrl).find(Boolean)
        if (!image) continue
        for (const sku of [product.sku, ...(product.sources ?? []).map((source) => source.sku)]) {
          if (asSku(sku)) pictures.set(asSku(sku), image)
        }
      }
    } catch {
      failed = true
    }
  }
  for (const { products } of postings) for (const product of products) product.image = pictures.get(product.sku) ?? ''
  return failed
}

function postingsPage(result) {
  const hasNext = result?.has_next
  const postings = result?.postings ?? (hasNext === false ? [] : undefined)
  if (!Array.isArray(postings) || (hasNext !== undefined && typeof hasNext !== 'boolean')) {
    const error = new Error('Некорректная страница списка FBS.')
    error.code = 'FBS_RESPONSE'
    throw error
  }
  return {
    postings, cursor: result.cursor,
    hasNext: hasNext ?? Boolean(result.cursor && postings.length >= pageSize)
  }
}

async function scanPostings(client, period, onPage, withFinancial = false) {
  const seen = new Set()
  let cursor = ''
  let pages = 0
  let financialUnavailable = false
  for (;;) {
    let result
    try {
      result = postingsPage(await client.request('fbsPostings', {
        cursor, limit: pageSize,
        filter: { ...period, integration_type_flow: ['ozon'] },
        ...(withFinancial ? { with: { financial_data: true } } : {})
      }))
    } catch (error) {
      // Some accounts can list shipments but cannot request the financial fields.
      if (withFinancial && !pages && (error.status === 400 || error.status === 403)) {
        withFinancial = false
        financialUnavailable = true
        continue
      }
      if (!pages) throw error
      return { complete: false, interrupted: true, financialUnavailable }
    }
    pages++
    onPage(result.postings)
    if (!result.hasNext) return { complete: true, interrupted: false, financialUnavailable }
    cursor = result.cursor
    if (typeof cursor !== 'string' || !cursor || seen.has(cursor) || pages >= maximumPages) {
      return { complete: false, interrupted: false, financialUnavailable }
    }
    seen.add(cursor)
  }
}

async function scanPostingRange(client, period, onPage, withFinancial = false) {
  const start = Date.parse(period.since)
  const end = Date.parse(period.to)
  const windowSize = 90 * 86400000
  const ranges = []
  for (let to = end; to > start;) {
    const since = Math.max(start, to - windowSize)
    ranges.push({ since: new Date(since).toISOString(), to: new Date(to).toISOString() })
    to = since
  }
  let scanned = 0
  let receivedPage = false
  let complete = true
  let interrupted = false
  let financialUnavailable = false
  let firstError
  for (const range of ranges) {
    try {
      const result = await scanPostings(client, range, (page) => {
        receivedPage = true
        scanned += page.length
        onPage(page, scanned)
      }, withFinancial)
      complete &&= result.complete
      interrupted ||= result.interrupted
      if (result.financialUnavailable) {
        withFinancial = false
        financialUnavailable = true
      }
    } catch (error) {
      firstError ??= error
      complete = false
      interrupted = true
      if ([401, 403, 404, 429].includes(error.status) || (!receivedPage && error.status !== 400)) break
    }
  }
  if (!receivedPage && firstError) throw firstError
  return { period, complete, interrupted, financialUnavailable }
}

async function searchBuyer(client, prefix, { now = Date.now(), progress = () => {} } = {}) {
  const period = annualPeriod(now)
  const cached = searchSessions.get(client)
  const session = cached ?? { byPrefix: new Map(), pictures: new Map(), syncedTo: 0 }
  const matches = () => session.byPrefix.get(prefix)
  let complete = true
  let interrupted = false
  if (now > session.syncedTo) {
    const since = cached ? new Date(Math.max(Date.parse(period.since), session.syncedTo - refreshOverlap)).toISOString() : period.since
    try {
      ({ complete, interrupted } = await scanPostingRange(client, { since, to: period.to }, (page, scanned) => {
        for (const posting of page) {
          const postingNumber = posting?.posting_number
          if (typeof postingNumber !== 'string') continue
          const buyer = postingNumber.split('-', 1)[0]
          const entries = session.byPrefix.get(buyer) ?? new Map()
          entries.set(postingNumber, postingDetails(posting))
          session.byPrefix.set(buyer, entries)
        }
        progress({ stage: 'postings', scanned, matched: matches()?.size ?? 0, cached: Boolean(cached) })
      }))
    } catch (error) {
      if (!cached) throw error
      complete = false
      interrupted = true
    }
    if (complete) {
      session.syncedTo = now
      searchSessions.set(client, session)
    }
  }
  const postings = [...(matches()?.values() ?? [])].filter(({ date }) => !date || Date.parse(date) >= Date.parse(period.since))
    .sort((a, b) => b.date.localeCompare(a.date) || a.postingNumber.localeCompare(b.postingNumber, 'ru', { numeric: true }))
  const imageWarning = await attachImages(client, postings, progress, session.pictures)
  return { prefix, period, postings, complete, interrupted, imageWarning }
}

function completedPosting({ status, substatus }) {
  if (status === 'cancelled') return 'cancelled'
  if (substatus === 'posting_in_pickup_point' || substatus === 'posting_conditionally_delivered') return 'pending'
  if (status === 'delivered' || substatus === 'posting_received' || substatus === 'posting_delivered') return 'received'
  return 'pending'
}

async function listRepeatBuyers(client, { now = Date.now(), progress = () => {} } = {}) {
  const buyers = new Map()
  const postingNumbers = new Set()
  let missingQuantities = false
  const { period, complete, interrupted, financialUnavailable } = await scanPostingRange(client, annualPeriod(now), (page, scanned) => {
    for (const posting of page) {
      const number = typeof posting?.posting_number === 'string' && /^(\d+)-(\d+)-\d+$/.exec(posting.posting_number)
      if (!number || posting.status === 'cancelled_from_split_pending' || postingNumbers.has(posting.posting_number)) continue
      postingNumbers.add(posting.posting_number)
      const prefix = number[1]
      const orderNumber = typeof posting.order_number === 'string' && posting.order_number.trim()
      const orderKey = orderNumber || prefix + '-' + number[2]
      const buyer = buyers.get(prefix) ?? { orders: new Set(), clusters: new Set(), received: 0, cancelled: 0 }
      buyer.orders.add(orderKey)
      const state = completedPosting(posting)
      if (state !== 'pending') {
        const products = posting.products
        if (!Array.isArray(products) || !products.length) {
          missingQuantities = true
        } else {
          for (const product of products) {
            const quantity = product?.quantity
            if (Number.isSafeInteger(quantity) && quantity > 0) buyer[state] += quantity
            else missingQuantities = true
          }
        }
      }
      const cluster = posting.financial_data?.cluster_to
      const name = typeof cluster === 'string' ? cluster.trim() : ''
      if (name) buyer.clusters.add(name)
      buyers.set(prefix, buyer)
    }
    progress({ stage: 'annual', scanned })
  }, true)
  const rows = []
  const totals = { received: 0, cancelled: 0 }
  for (const [prefix, buyer] of buyers) {
    const { received, cancelled } = buyer
    totals.received += received
    totals.cancelled += cancelled
    const orders = buyer.orders.size
    if (orders <= 2) continue
    rows.push({ prefix, orders, received, cancelled, clusters: [...buyer.clusters].sort((a, b) => a.localeCompare(b, 'ru')) })
  }
  rows.sort((a, b) => b.orders - a.orders || a.prefix.localeCompare(b.prefix))
  return { period, rows, totals, complete, interrupted, financialUnavailable, missingQuantities }
}

module.exports = { buyerPrefix, searchBuyer, listRepeatBuyers }
