const maximumPages = 10000
const pageSize = 100

function buyerPrefix(value) {
  const match = typeof value === 'string' && /^(\d{1,32})(?:-\d{1,20}-\d{1,12})?$/.exec(value.trim())
  return match ? match[1] : ''
}

function threeMonths(now) {
  const end = new Date(now)
  const start = new Date(now)
  const originalDay = start.getUTCDate()
  start.setUTCDate(1)
  start.setUTCMonth(start.getUTCMonth() - 3)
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

async function attachImages(client, postings, progress) {
  const skus = [...new Set(postings.flatMap(({ products }) => products.map(({ sku }) => sku).filter(Boolean)))]
  if (!skus.length) return false
  progress({ stage: 'images' })
  const pictures = new Map()
  let failed = false
  for (let offset = 0; offset < skus.length; offset += 100) {
    try {
      const result = await client.request('productInfo', { sku: skus.slice(offset, offset + 100) })
      if (!Array.isArray(result?.items)) throw new Error('Invalid product response')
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

async function searchBuyer(client, prefix, { now = Date.now(), progress = () => {} } = {}) {
  const period = threeMonths(now)
  const matches = new Map()
  const seen = new Set()
  let cursor = ''
  let pages = 0
  let scanned = 0
  let complete = true
  let interrupted = false
  for (;;) {
    let result
    try {
      result = await client.request('fbsPostings', {
        cursor, limit: pageSize, sort_dir: 'DESC',
        filter: { ...period, integration_type_flow: ['ozon'] }
      })
      if (!Array.isArray(result?.postings) || typeof result.has_next !== 'boolean') {
        throw new Error('Некорректная страница списка FBS.')
      }
    } catch (error) {
      if (!pages) throw error
      complete = false
      interrupted = true
      break
    }
    pages++
    scanned += result.postings.length
    for (const posting of result.postings) {
      const postingNumber = posting?.posting_number
      if (typeof postingNumber !== 'string' || postingNumber.split('-', 1)[0] !== prefix || matches.has(postingNumber)) continue
      matches.set(postingNumber, postingDetails(posting))
    }
    progress({ stage: 'postings', scanned, matched: matches.size })
    if (!result.has_next) break
    cursor = result.cursor
    if (typeof cursor !== 'string' || !cursor || seen.has(cursor) || pages >= maximumPages) {
      complete = false
      break
    }
    seen.add(cursor)
  }
  const postings = [...matches.values()].sort((a, b) => b.date.localeCompare(a.date) ||
    a.postingNumber.localeCompare(b.postingNumber, 'ru', { numeric: true }))
  const imageWarning = await attachImages(client, postings, progress)
  return { prefix, period, postings, complete, interrupted, imageWarning }
}

module.exports = { buyerPrefix, threeMonths, searchBuyer }
