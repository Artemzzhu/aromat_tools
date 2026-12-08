const day = 86400000
const schemes = ['FBS', 'FBO']
const returnTypes = new Set(['Cancellation', 'FullReturn', 'PartialReturn', 'ClientReturn'])
const resolved = new Set(['ReceivedBySeller', 'ReturnedToOzon', 'Utilized', 'Utilizing'])
const inTransit = new Set(['MovingToSeller', 'ReturningToSellerByCourier', 'MovingToOzon', 'WaitingShipment'])
const str = (value) => typeof value === 'string' || typeof value === 'number' ? String(value).trim() : ''
const quantity = (value) => Number.isSafeInteger(value) && value > 0 ? value : 0
const idFor = (scheme, posting) => JSON.stringify([scheme, posting])
const skuKey = (product) => str(product?.sku) && str(product.sku) !== '0' ? 'sku:' + str(product.sku)
  : str(product?.offer_id) ? 'offer:' + str(product.offer_id) : ''

function explicitLoss(value) {
  const text = str(value).toLowerCase().replaceAll('ё', 'е')
  if (/(?:не |риск |возможн|подозрен|провер|поиск)/u.test(text)) return false
  return /(?:^|[^а-я])(?:утерян[аыо]?|утрачен[аыо]?|потерян[аыо]?|утрата (?:товара|отправления|заказа)|утеря (?:товара|отправления|заказа))(?![а-я])/u.test(text)
}

function validateLostInput(input) {
  const date = (value) => {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return NaN
    const timestamp = Date.parse(value)
    return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === value ? timestamp : NaN
  }
  const from = date(input?.from)
  const to = date(input?.to)
  const delay = input?.delay
  if (!(to >= from && to - from < 366 * day) || !Number.isInteger(delay) || delay < 1 || delay > 365) return null
  return { from: input.from, to: input.to, delay, start: from, end: to + day - 1 }
}

async function paged(request, rowsKey, nextCursor, onPage, { limit, initialCursor = '' }) {
  let cursor = initialCursor
  const seen = new Set()
  for (let page = 0; page < 10000; page++) {
    const response = await request(cursor)
    const hasNext = response?.has_next
    const rows = response?.[rowsKey] ?? (hasNext === false ? [] : undefined)
    if (!Array.isArray(rows) || (hasNext !== undefined && typeof hasNext !== 'boolean')) throw new Error('Формат ответа Ozon')
    onPage(rows)
    const next = nextCursor(response, rows)
    if (hasNext === false || (hasNext === undefined && rows.length < limit)) return
    if (!next || next === cursor || seen.has(next)) throw new Error('Пагинация Ozon прервалась')
    seen.add(next)
    cursor = next
  }
  throw new Error('Превышено число страниц Ozon')
}

function compactReturn(entry) {
  return {
    id: str(entry.id), sourceId: str(entry.source_id), posting: str(entry.posting_number), type: str(entry.type),
    product: entry.product, state: str(entry.visual?.status?.sys_name),
    status: str(entry.visual?.status?.display_name || entry.visual?.status?.sys_name),
    date: str(entry.visual?.change_moment || entry.logistic?.return_date),
    place: str(entry.place?.name || entry.target_place?.name),
    compensation: str(entry.compensation_status?.status?.display_name || entry.compensation_status?.status?.sys_name),
    compensationCode: str(entry.compensation_status?.status?.sys_name)
  }
}

function reconcile(posting, entries, canCheckMissing, delay, now) {
  const superseded = new Set(entries.map(({ sourceId }) => sourceId).filter(Boolean))
  const current = entries.filter(({ id }) => !superseded.has(id))
  const positions = new Map()
  function position(product) {
    const key = skuKey(product)
    if (!key) return
    const existing = positions.get(key)
    if (existing) return existing
    const row = { offerId: str(product.offer_id), sku: str(product.sku), name: str(product.name),
      sent: posting.hasComposition ? 0 : null, returned: 0, suspected: 0, confirmed: 0, checks: 0, returns: [], notes: [] }
    positions.set(key, row)
    return row
  }
  for (const product of posting.products) {
    const row = position(product)
    if (row && !product.is_marketplace_buyout) row.sent += quantity(product.quantity)
  }
  let unidentified = false
  for (const entry of current) {
    const key = skuKey(entry.product)
    let row = positions.get(key)
    if (!row && str(entry.product?.offer_id)) {
      const byOffer = [...positions.values()].filter((item) => item.offerId === str(entry.product.offer_id) &&
        (!item.sku || !str(entry.product.sku) || str(entry.product.sku) === '0'))
      if (byOffer.length === 1) row = byOffer[0]
    }
    row ??= position(entry.product)
    if (row) row.returns.push(entry)
    if (!row || row.sent === 0 || !quantity(entry.product?.quantity)) unidentified = true
  }
  const aged = (date) => Number.isFinite(Date.parse(date)) && now - Date.parse(date) >= delay * day
  for (const row of positions.values()) {
    let accounted = 0
    for (const entry of row.returns) {
      const units = quantity(entry.product?.quantity)
      accounted += units
      if (resolved.has(entry.state)) {
        if (entry.state === 'ReceivedBySeller' || entry.state === 'ReturnedToOzon') row.returned += units
      } else if (explicitLoss(entry.status)) {
        row.confirmed += units
        row.notes.push('Ozon указал утрату в статусе возврата')
      } else if (aged(entry.date) && inTransit.has(entry.state)) {
        row.suspected += units
        row.notes.push('Статус возврата без изменений не менее ' + delay + ' дн.')
      }
    }
    const gap = Math.max(0, (row.sent ?? 0) - accounted)
    if (gap && canCheckMissing && !unidentified) {
      if (explicitLoss(posting.reason)) {
        row.confirmed += gap
        row.notes.push('Ozon указал утрату в причине отмены')
      } else if (posting.scheme === 'FBS' && aged(posting.handoff)) {
        row.suspected += gap
        row.notes.push('Возврат части товара не найден. Передача в доставку была не менее ' + delay + ' дн. назад')
      } else if (!row.returns.length && (posting.scheme === 'FBO' ||
        posting.scheme === 'FBS' && !posting.handoff && posting.assembled)) {
        row.checks += gap
        row.notes.push(posting.scheme === 'FBO' ? 'Возврат не найден. Нужна проверка движения товара на складе Ozon'
          : 'Возврат не найден. Передачу товара нужно сверить с актом отгрузки')
      }
    }
    if (row.sent !== null && accounted > row.sent) {
      row.notes.push('Количество в возвратах выше состава отправления. Нужна сверка.')
      row.checks = Math.max(row.checks, accounted - row.sent)
      row.suspected = 0
      row.confirmed = 0
    }
    row.reason = [...new Set(row.notes)].join('. ')
  }
  return [...positions.values()].filter((row) => row.sent || row.returns.length).map((row) => ({
    ...row, scheme: posting.scheme, posting: posting.number, date: posting.date, handoff: posting.handoff,
    cancellation: posting.reason
  }))
}

async function loadLostItems(client, input, { progress = () => {}, now = Date.now() } = {}) {
  const issues = []
  const postings = new Map()
  const records = new Map()
  const checked = new Set()
  const addIssue = (stage, scope, error) => issues.push({
    stage, scope, reason: Number.isInteger(error?.status) ? 'HTTP ' + error.status : 'Не удалось полностью загрузить данные'
  })
  const windows = []
  for (let from = input.start, end = Math.min(input.end, now); from <= end;) {
    const through = Math.min(end, from + 90 * day - 1)
    windows.push({ since: new Date(from).toISOString(), to: new Date(through).toISOString() })
    from = through + 1
  }

  function saveReturns(scheme, list) {
    for (const raw of list) {
      if (raw?.schema && str(raw.schema).toUpperCase() !== scheme) continue
      if (!raw) continue
      const entry = compactReturn(raw)
      if (!entry.id || !entry.posting) continue
      const key = idFor(scheme, entry.posting)
      if (!records.has(key)) records.set(key, new Map())
      records.get(key).set(entry.id, entry)
    }
  }

  for (const scheme of schemes) {
    progress({ stage: 'Отменённые отправления ' + scheme, count: postings.size })
    for (const { since, to } of windows) try {
      await paged((cursor) => client.request(scheme === 'FBS' ? 'fbsPostings' : 'lostFboPostings', {
        cursor, limit: 100, filter: { since, to, statuses: ['cancelled'], ...(scheme === 'FBS' ? { integration_type_flow: ['ozon'] } : {}) }
      }), 'postings', ({ cursor }) => cursor, (rows) => {
        for (const row of rows) {
          const number = str(row.posting_number)
          if (!number || row.status !== 'cancelled') continue
          const handoff = str(row.delivering_date)
          const reason = str(row.cancellation?.cancel_reason)
          const assembled = row.cancellation?.cancelled_after_ship === true
          if (scheme === 'FBS' && !Number.isFinite(Date.parse(handoff)) && !assembled && !explicitLoss(reason)) continue
          postings.set(idFor(scheme, number), { scheme, number, handoff, reason, assembled,
            date: str(row.in_process_at || row.created_at), products: Array.isArray(row.products) ? row.products : [],
            hasComposition: Array.isArray(row.products) && row.products.length > 0 })
        }
      }, { limit: 100 })
    } catch (error) { addIssue('Отменённые отправления', scheme, error) }

    const readReturns = (filter) => paged((last_id) => client.request('lostReturns', {
      filter: { ...filter, return_schema: scheme }, limit: 500,
      last_id: Number.isSafeInteger(Number(last_id)) ? Number(last_id) : JSON.rawJSON(last_id)
    }), 'returns', (_response, rows) => {
      const id = str(rows.at(-1)?.id)
      return /^[1-9]\d{0,18}$/.test(id) ? id : undefined
    }, (page) => saveReturns(scheme, page), { limit: 500, initialCursor: '0' })

    progress({ stage: 'Возвраты ' + scheme, count: records.size })
    for (const { since, to } of windows) try {
      await readReturns({ visual_status_change_moment: { time_from: since, time_to: to } })
    } catch (error) { addIssue('Возвраты за период', scheme, error) }

    const candidates = [...postings.values()].filter((posting) => posting.scheme === scheme)
    for (let offset = 0; offset < candidates.length; offset += 50) {
      const numbers = candidates.slice(offset, offset + 50).map(({ number }) => number)
      try {
        await readReturns({ posting_numbers: numbers })
        for (const number of numbers) checked.add(idFor(scheme, number))
      } catch (error) { addIssue('Сверка возвратов', scheme + ' · ' + numbers[0], error) }
      progress({ stage: 'Сверка возвратов ' + scheme, count: offset + numbers.length })
    }
  }

  for (const [key, entries] of records) {
    if (postings.has(key)) continue
    const entry = [...entries.values()].find(({ type }) => returnTypes.has(type))
    if (entry) {
      const [scheme, number] = JSON.parse(key)
      postings.set(key, { scheme, number, handoff: '', reason: '', date: entry.date, products: [], hasComposition: false })
    }
  }
  const rows = [...postings].flatMap(([key, posting]) => reconcile(posting, [...(records.get(key)?.values() ?? [])],
    checked.has(key), input.delay, now))
  rows.sort((a, b) => b.confirmed - a.confirmed || b.suspected - a.suspected || b.checks - a.checks || b.date.localeCompare(a.date))

  const finance = await loadLossAccruals(client, rows, progress, addIssue)
  return { from: input.from, to: input.to, delay: input.delay, rows, issues, finance,
    totals: rows.reduce((totals, row) => ({
      suspected: totals.suspected + row.suspected, confirmed: totals.confirmed + row.confirmed, checks: totals.checks + row.checks
    }), { suspected: 0, confirmed: 0, checks: 0 }) }
}

async function loadLossAccruals(client, rows, progress, addIssue) {
  const candidates = [...new Set(rows.filter((row) => row.confirmed || row.suspected || row.checks ||
    row.returns.some((entry) => entry.compensation)).map((row) => row.posting))]
  const finance = []
  if (!candidates.length) return finance
  progress({ stage: 'Сверка начислений', count: 0 })
  let types
  try {
    const result = await client.request('lostAccrualTypes', {})
    if (!Array.isArray(result?.accrual_types)) throw new Error('Некорректный список начислений')
    types = new Map(result.accrual_types.filter(({ name }) => /(?:декомпенсац|компенсац.*(?:утрат|утер|потер|поврежд)|(?:утрат|утер|потер|поврежд).*компенсац)/iu.test(str(name)))
      .map(({ id, name }) => [str(id), str(name)]))
  } catch (error) {
    addIssue('Справочник начислений', 'Ozon', error)
    return finance
  }
  if (!types.size) {
    addIssue('Справочник начислений', 'Типы компенсаций за утрату и повреждение не определены')
    return finance
  }
  for (let offset = 0; offset < candidates.length; offset += 200) {
    const group = candidates.slice(offset, offset + 200)
    try {
      const result = await client.request('lostAccrualPostings', { posting_numbers: group })
      if (!Array.isArray(result?.posting_accruals)) throw new Error('Некорректный список начислений')
      for (const posting of result.posting_accruals) {
        for (const entry of posting.accruals ?? []) {
          const type = types.get(str(entry.type_id))
          if (!type) continue
          finance.push({ posting: str(posting.posting_number), sku: str(entry.sku) === '0' ? '' : str(entry.sku),
            type, date: str(entry.accrual_date), amount: str(entry.accrued?.amount), currency: str(entry.accrued?.currency) })
        }
      }
    } catch (error) { addIssue('Начисления', group[0], error) }
    progress({ stage: 'Сверка начислений', count: offset + group.length })
  }
  return finance
}

module.exports = { loadLostItems, validateLostInput }
