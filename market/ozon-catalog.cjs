async function paginate(client, method, body, extract, cursorName) {
  const values = []
  const seen = new Set()
  let cursor = ''
  while (true) {
    const response = await client.request(method, { ...body, [cursorName]: cursor })
    const { rows, next, total } = extract(response)
    if (!Array.isArray(rows)) throw new Error('Ozon не вернул ожидаемую страницу каталога.')
    values.push(...rows)
    const expected = Number(total)
    const hasTotal = total != null && Number.isSafeInteger(expected) && expected >= 0
    if (!next || !rows.length || hasTotal && values.length >= expected) {
      if (hasTotal && values.length < expected) throw new Error('В каталоге Ozon отсутствуют страницы.')
      break
    }
    if (seen.has(next) || seen.size >= 10000) throw new Error('Пагинация каталога Ozon прервалась.')
    seen.add(next)
    cursor = next
  }
  return values
}

async function loadOzonCatalog(client) {
  const filter = { visibility: 'ALL' }
  const products = await paginate(client, 'productList', { filter, limit: 500 }, (response) => ({
    rows: response.result?.items, next: response.result?.last_id,
    total: response.result?.total_items ?? response.result?.total
  }), 'last_id')
  const prices = await paginate(client, 'productPrices', { filter, limit: 500 }, (response) => ({
    rows: response.items, next: response.cursor, total: response.total_items ?? response.total
  }), 'cursor')
  const attributes = await paginate(client, 'productAttributes', { filter, limit: 500 }, (response) => ({
    rows: response.result, next: response.last_id, total: response.total
  }), 'last_id')
  const attrs = new Map(attributes.map((item) => [String(item.id), item]))
  const priceById = new Map(prices.map((item) => [String(item.product_id), item.price]))
  const ids = [...new Set(products.map((item) => String(item.product_id)))]
  const info = []
  for (let start = 0; start < ids.length; start += 500) {
    const result = await client.request('productInfo', { product_id: ids.slice(start, start + 500) })
    if (!Array.isArray(result.items)) throw new Error('Ozon не вернул карточки товаров.')
    info.push(...result.items)
  }
  const received = new Set(info.map(({ id }) => String(id)))
  if (ids.some((id) => !received.has(id))) throw new Error('Ozon вернул неполный каталог.')
  const syncedAt = new Date().toISOString()
  return info.map((item) => {
    const id = String(item.id)
    const details = attrs.get(id)
    const price = priceById.get(id)
    const brand = details?.attributes?.find(({ id }) => id === 85)?.values?.[0]?.value
    return { id, sku: item.sku == null ? '' : String(item.sku), offerId: item.offer_id, name: item.name, brand,
      barcodes: item.barcodes ?? [], image: item.primary_image?.[0] ?? item.images?.[0],
      attributes: details?.attributes ?? [], cost: price?.currency_code === 'RUB' ? price.net_price : null,
      price: item.currency_code === 'RUB' ? item.price : null, syncedAt }
  })
}

module.exports = { loadOzonCatalog }
