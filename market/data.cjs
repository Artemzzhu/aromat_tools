const { cents, characteristics, matchProduct, indexMatches, signature, economics, levels } = require('./analysis.cjs')

const { salesFor } = require('./sales.cjs')

const day = 86400000
const key = (...parts) => JSON.stringify(parts)
const uniqueBy = (items, identify) => [...new Map(items.map((item) => [identify(item), item])).values()]

function normalizeSnapshot({ catalog, prices, stocks, offers, syncedAt, warnings }) {
  const mappings = new Map(catalog.map(({ offer, mapping }) => [offer?.offerId, {
    name: offer?.name, brand: offer?.vendor, barcodes: offer?.barcodes ?? [],
    attributes: offer?.params ?? [], image: offer?.pictures?.[0], sku: mapping?.marketSku
  }]))
  const priceById = new Map(prices.filter(({ price }) => price?.currencyId === 'RUR')
    .map(({ offerId, price }) => [offerId, { value: cents(price.value), crossed: cents(price.discountBase) }]))
  const stockById = new Map()
  const warehouseStocks = new Map()
  for (const warehouse of stocks) {
    if (warehouse.warehouseId == null) continue
    for (const item of warehouse.offers ?? []) {
      const count = item.stocks?.find(({ type }) => type === 'AVAILABLE')?.count
      if (Number.isSafeInteger(count) && count >= 0) {
        warehouseStocks.set(key(warehouse.warehouseId, item.offerId), { offerId: item.offerId, count })
      }
    }
  }
  for (const { offerId, count } of warehouseStocks.values()) stockById.set(offerId, (stockById.get(offerId) ?? 0) + count)
  const rows = uniqueBy(offers, (item) => item.offerId).map((item) => {
    const params = item.params?.discountParams
    return {
      ...mappings.get(item.offerId), offerId: item.offerId, status: item.status,
      name: mappings.get(item.offerId)?.name ?? item.offerId,
      price: priceById.get(item.offerId)?.value ?? null, crossedPrice: priceById.get(item.offerId)?.crossed ?? null, stock: stockById.get(item.offerId) ?? null,
      promoPrice: cents(params?.promoPrice), promoCrossedPrice: cents(params?.price), maxPromoPrice: cents(params?.maxPromoPrice),
      autoShops: item.autoParticipatingDetails?.campaignIds ?? [],
      thresholds: Object.fromEntries(levels.map(([name]) => [name, cents(params?.bestPriceLevels?.[name])]))
    }
  })
  return { rows, syncedAt, warnings }
}

function updateOzon(state, clientId, products) {
  const previous = new Map((state.ozon?.clientId === clientId ? state.ozon.products : []).map((item) => [item.id, item]))
  const syncedAt = new Date().toISOString()
  state.costHistory ??= []
  for (const product of products) {
    const before = cents(previous.get(product.id)?.cost) || null
    const after = cents(product.cost) || null
    if (before !== after) state.costHistory.push({ clientId, ozonId: product.id, before, after, detectedAt: syncedAt })
  }
  state.ozon = { clientId, syncedAt, products }
}

function buildRows(state, scope, snapshot, now = Date.now()) {
  const products = (state.ozon?.products ?? []).map((item) => ({ ...item, characteristics: characteristics(item) }))
  const candidatesFor = indexMatches(products)
  const limits = state.limits?.[key(scope.account, scope.shop)] ?? { unit: 0, margin: 0, discount: 100, stock: 1 }
  const synchronized = state.ozon?.syncedAt
  const sales = state.sales?.[key(scope.account, scope.shop)]
  const costHistory = new Map()
  for (const entry of state.costHistory ?? []) {
    if (entry.clientId !== state.ozon?.clientId) continue
    const entries = costHistory.get(entry.ozonId) ?? []
    entries.push(entry)
    costHistory.set(entry.ozonId, entries)
  }
  return snapshot.rows.map((row) => {
    const id = key(scope.account, scope.business, row.offerId)
    let link = state.links?.[id]
    if (link && !link.rejected && link.clientId !== state.ozon?.clientId) link = { ...link, ozonId: '' }
    const knownLink = link?.rejected ? undefined : link
    const candidates = candidatesFor(row, knownLink, state.matchRules)
    let match = matchProduct(row, candidates, knownLink, state.matchRules)
    if (link?.rejected) match = { ...match, product: undefined, status: 'Связь отключена' }
    const automatic = match.product && !link ? {
      ozonId: match.product.id, clientId: state.ozon.clientId, automatic: true,
      marketSignature: signature(row), ozonSignature: signature(match.product), confirmedAt: new Date(now).toISOString()
    } : null
    const financial = state.financial?.[key(scope.account, scope.shop, row.offerId)]
    const manual = state.manual?.[id]
    const pack = characteristics(row).packs
    const ozonPack = match.product?.characteristics?.packs
    const ozonCost = pack && pack === ozonPack ? cents(match.product?.cost) || null : null
    const cost = manual?.cost ?? ozonCost
    const costAt = manual?.changedAt ?? (ozonCost ? synchronized : null)
    const stale = Boolean(!manual && ozonCost && now - Date.parse(synchronized) > 7 * day)
    const analysis = { ...row, cost, costAt, stale, id,
      costSource: manual ? 'Вручную' : ozonCost ? 'Ozon' : '',
      ozonId: match.product?.id, ozonOffer: match.product?.offerId, ozonPrice: cents(match.product?.price),
      candidates: match.candidates.slice(0, 5), matchStatus: match.status, financial,
      costHistory: (costHistory.get(match.product?.id) ?? []).slice(-20),
      sales: salesFor(sales, row.offerId, row.stock), marketSyncedAt: snapshot.syncedAt }
    return { ...analysis, economics: economics(analysis, financial, limits), automatic }
  })
}

module.exports = { key, uniqueBy, normalizeSnapshot, updateOzon, buildRows }
