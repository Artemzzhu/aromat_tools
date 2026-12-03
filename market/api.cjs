const { setTimeout: sleep } = require('node:timers/promises')
const base = 'https://api.partner.market.yandex.ru'
const pathId = (id) => encodeURIComponent(String(id))

function createMarketClient(token, { fetch = globalThis.fetch, wait = sleep } = {}) {
  async function request(method, path, body, query = {}, attempts = 4) {
    const url = new URL(base + path)
    for (const [name, value] of Object.entries(query)) if (value) url.searchParams.set(name, value)
    for (let attempt = 0; attempt < attempts; attempt++) {
      let response
      try {
        response = await fetch(url.href, { method, redirect: 'error', signal: AbortSignal.timeout(25000),
          headers: { 'Api-Key': token, 'Content-Type': 'application/json' },
          body: body === undefined ? undefined : JSON.stringify(body) })
      } catch {
        if (attempt === attempts - 1) throw new Error('Яндекс Маркет недоступен.')
      }
      const code = response?.status
      if (response?.ok) {
        let data
        try { data = await response.json() } catch { throw new Error('Яндекс Маркет вернул нечитаемый ответ.') }
        if (!data || (data.status && data.status !== 'OK')) throw new Error('Яндекс Маркет вернул ошибку запроса.')
        return data.result ?? data
      }
      if (response?.body) await response.body.cancel().catch(() => {})
      if (code === 401 || code === 403) throw new Error('Яндекс Маркет отклонил запрос. Проверьте токен и его права.')
      if (code && code !== 429 && code !== 408 && code < 500 || attempt === attempts - 1) {
        throw new Error('Яндекс Маркет вернул HTTP ' + code + '.')
      }
      const header = response?.headers.get('Retry-After')
      const seconds = Number(header)
      const ms = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(header) - Date.now()
      await wait(Math.max(1000 * 2 ** attempt, Number.isFinite(ms) ? ms : 0))
    }
  }

  async function pages(method, path, body, field) {
    const rows = []
    const seen = new Set()
    let pageToken
    do {
      const data = await request(method, path, body, { pageToken })
      if (!Array.isArray(data[field])) throw new Error('Яндекс Маркет не вернул ожидаемый список.')
      rows.push(...data[field])
      pageToken = data.paging?.nextPageToken
      if (pageToken && (seen.has(pageToken) || seen.size >= 10000)) throw new Error('Пагинация Яндекс Маркета прервалась.')
      if (pageToken) seen.add(pageToken)
    } while (pageToken)
    return rows
  }

  const business = (id) => '/v2/businesses/' + pathId(id)
  const campaign = (id) => '/v2/campaigns/' + pathId(id)
  return {
    campaigns: () => pages('GET', '/v2/campaigns', undefined, 'campaigns'),
    scopes: async () => {
      const data = await request('POST', '/v2/auth/token')
      if (!Array.isArray(data.apiKey?.authScopes)) throw new Error('Маркет не вернул список разрешений токена.')
      return data.apiKey.authScopes
    },
    promos: async (id) => {
      const data = await request('POST', business(id) + '/promos', {})
      if (!Array.isArray(data.promos)) throw new Error('Маркет не вернул список акций.')
      return data.promos
    },
    generateReport: (kind, body) => {
      const paths = { orders: '/v2/reports/united-orders/generate', services: '/v2/reports/united-marketplace-services/generate' }
      if (!Object.hasOwn(paths, kind)) throw new Error('Яндекс Маркет: неизвестный тип отчёта.')
      return request('POST', paths[kind], body, { format: 'FILE' })
    },
    reportInfo: (id) => request('GET', '/v2/reports/info/' + pathId(id)),
    updateParticipation: (id, promoId, offers) => request('POST', business(id) + '/promos/offers/update',
      { promoId, offers }, {}, 1),
    deleteParticipation: (id, promoId, offerIds) => request('POST', business(id) + '/promos/offers/delete',
      { promoId, offerIds, deleteAllOffers: false }, {}, 1),
    orders: (businessId, campaignId, period) => pages('POST', '/v1/businesses/' + pathId(businessId) + '/orders', {
      campaignIds: [Number(campaignId)], dates: { creationDateFrom: period.from, creationDateTo: period.to },
      fake: false, sourcePlatforms: ['MARKET']
    }, 'orders'),
    offerMappings: (id) => pages('POST', business(id) + '/offer-mappings', {}, 'offerMappings'),
    offers: (id, promoId) => pages('POST', business(id) + '/promos/offers', { promoId }, 'offers'),
    prices: (id) => pages('POST', campaign(id) + '/offer-prices', {}, 'offers'),
    stocks: (id) => pages('POST', campaign(id) + '/offers/stocks', {}, 'warehouses')
  }
}

module.exports = { createMarketClient }
