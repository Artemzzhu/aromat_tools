const { app, BrowserWindow, dialog, ipcMain, safeStorage } = require('electron')
const { randomUUID } = require('node:crypto')
const path = require('node:path')
const { createMarketStore } = require('./store.cjs')
const { createMarketClient } = require('./api.cjs')
const { cents, signature, matchProduct } = require('./analysis.cjs')
const { key, uniqueBy, normalizeSnapshot, updateOzon, buildRows } = require('./data.cjs')

const describe = (message) => Object.assign(new Error(message), { display: true })
const cleanId = (value) => typeof value === 'string' && /^\d{1,20}$/.test(value) ? value : ''
const publicAccount = ({ token, ...account }) => account
const shopLabel = (model) => model === 'FBS' ? 'FBS / Экспресс' : model
const now = () => new Date().toISOString()

function registerMarket(ozon) {
  const store = createMarketStore(path.join(app.getPath('userData'), 'market'), safeStorage)
  let queue = Promise.resolve()
  let reportCache
  function handle(name, handler) {
    ipcMain.handle('market:' + name, (event, input) => {
      const job = queue.then(async () => {
        try {
          return { ok: true, data: await handler(input ?? {}, event) }
        } catch (error) {
          const message = error?.message ?? ''
          const safe = error?.display || /^(Яндекс Маркет|Маркет не вернул|Пагинация|Безопасное хранилище|Не удалось (прочитать данные модуля|открыть хранилище|сохранить данные модуля)|Локальные данные модуля)/u.test(message)
          return { ok: false, error: safe ? message : 'Операцию не удалось завершить. Повторите попытку.' }
        }
      })
      queue = job.then(() => {})
      return job
    })
  }
  async function saveData(state) {
    reportCache = undefined
    await store.saveData(state)
  }
  async function discover(input, account) {
    const token = typeof input.token === 'string' ? input.token.trim() || account?.token : account?.token
    if (!token || !/^[!-~]{1,2048}$/.test(token)) throw describe('Введите токен Яндекс Маркета.')
    const businessId = cleanId(input.businessId)
    const campaignId = cleanId(input.campaignId)
    if (input.businessId && !cleanId(input.businessId) || input.campaignId && !cleanId(input.campaignId)) {
      throw describe('Business ID и Campaign ID должны состоять из цифр.')
    }
    const client = createMarketClient(token)
    const scopes = await client.scopes()
    const campaigns = await client.campaigns()
    const shops = campaigns.flatMap((item) => {
      if (!item.id || !item.business?.id) return []
      const id = String(item.id)
      const business = String(item.business.id)
      return [{ id, business, name: item.domain || item.business.name || id, model: shopLabel(item.placementType) }]
    }).filter((shop) => !businessId || shop.business === businessId)
    if (!shops.length) throw describe('Токену недоступны магазины выбранного кабинета.')
    if (campaignId && !shops.some(({ id }) => id === campaignId)) throw describe('Campaign ID не найден среди доступных магазинов.')
    const model = ['FBY', 'FBS', 'DBS', 'Экспресс'].includes(input.model) ? input.model : ''
    if (campaignId && model && !shops.find(({ id }) => id === campaignId).model?.includes(model)) {
      throw describe('Выбранная модель не совпадает с моделью магазина.')
    }
    const selected = shops.find(({ id }) => id === campaignId) ?? shops[0]
    return { token, businessId, campaignId: selected.id, shops: uniqueBy(shops, (shop) => shop.id),
      model, scopes, connectionAt: now() }
  }
  async function scopeFor(input) {
    const account = (await store.accounts()).find(({ id }) => id === input.account)
    const shop = account?.shops.find(({ id }) => id === input.shop)
    if (!shop) throw describe('Выберите кабинет и магазин Яндекс Маркета.')
    return { account: account.id, shop: shop.id, business: shop.business, token: account.token }
  }
  const shopKey = (scope) => key(scope.account, scope.shop)
  const snapshotKey = (scope, promo) => key(scope.account, scope.shop, promo)
  async function loadPromos(client, scope) {
    const promos = await client.promos(scope.business)
    return uniqueBy(promos.filter((item) => typeof item.id === 'string'), (item) => item.id).map((item) => ({
      id: item.id, name: item.name, from: item.period?.dateTimeFrom, to: item.period?.dateTimeTo,
      deadline: item.bestsellerInfo?.entryDeadline, participating: item.participating, bestseller: item.bestsellerInfo?.bestseller === true
    }))
  }
  function report(state, scope, promo) {
    const id = snapshotKey(scope, promo)
    const snapshot = state.snapshots?.[id]
    if (!snapshot) return null
    if (reportCache?.id !== id || Date.now() >= reportCache.expires) {
      const rows = buildRows(state, scope, snapshot)
      reportCache = { id, expires: Date.now() + 60000, data: { ...snapshot, rows, ozonAt: state.ozon?.syncedAt,
        limits: state.limits?.[shopKey(scope)], matchRules: state.matchRules, salesAt: state.sales?.[shopKey(scope)]?.at } }
    }
    return reportCache.data
  }
  async function saveAutomatic(state, scope, promo) {
    for (const row of report(state, scope, promo)?.rows ?? []) {
      if (row.automatic) {
        state.links ??= {}
        state.links[row.id] = row.automatic
      }
    }
    await saveData(state)
  }

  handle('accounts', () => store.accounts().then((items) => items.map(publicAccount)))
  handle('check', async (input) => {
    const old = (await store.accounts()).find(({ id }) => id === input.id)
    return publicAccount(await discover(input, old))
  })
  handle('save-account', async (input) => {
    const accounts = await store.accounts()
    const old = accounts.find(({ id }) => id === input.id)
    const name = typeof input.name === 'string' ? input.name.trim().slice(0, 100) : ''
    if (!name) throw describe('Введите название кабинета.')
    const details = await discover(input, old)
    const changedCabinet = old && (!details.businessId || !old.businessId
      ? !old.shops.some((shop) => details.shops.some(({ business }) => business === shop.business))
      : old.businessId !== details.businessId)
    const id = old && !changedCabinet ? old.id : randomUUID()
    const saved = { id, name, ...details }
    await store.saveAccounts([...accounts.filter((item) => item !== old), saved])
    return publicAccount(saved)
  })
  handle('delete-account', async ({ id }) => {
    await store.saveAccounts((await store.accounts()).filter((item) => item.id !== id))
    reportCache = undefined
    return true
  })
  handle('promos', async (input) => {
    const scope = await scopeFor(input)
    const state = await store.data()
    state.promos ??= {}
    if (input.refresh) {
      state.promos[shopKey(scope)] = await loadPromos(createMarketClient(scope.token), scope)
      await saveData(state)
    }
    return state.promos[shopKey(scope)] ?? []
  })
  handle('cached', async (input) => {
    const scope = await scopeFor(input)
    return report(await store.data(), scope, input.promo)
  })
  async function fetchSnapshot(scope, promo, event) {
    const client = createMarketClient(scope.token)
    const progress = (message) => {
      if (!event.sender.isDestroyed()) event.sender.send('market:progress', message)
    }
    progress('Загружаем каталог Маркета…')
    const catalog = await client.offerMappings(scope.business)
    progress('Загружаем товары акции…')
    const offers = await client.offers(scope.business, promo.id)
    const warnings = []
    const optional = async (label, load) => {
      progress('Загружаем ' + label + '…')
      try { return await load() } catch {
        warnings.push('Маркет не вернул ' + label + ' для выбранного магазина.')
        return []
      }
    }
    const prices = await optional('цены', () => client.prices(scope.shop))
    const stocks = await optional('остатки', () => client.stocks(scope.shop))
    return normalizeSnapshot({ catalog, prices, stocks, offers, syncedAt: now(), warnings })
  }
  handle('sync', async (input, event) => {
    const scope = await scopeFor(input)
    const state = await store.data()
    const promo = state.promos?.[shopKey(scope)]?.find(({ id }) => id === input.promo)
    if (!promo) throw describe('Загрузите список акций и выберите акцию.')
    const snapshot = await fetchSnapshot(scope, promo, event)
    state.snapshots ??= {}
    state.snapshots[snapshotKey(scope, promo.id)] = snapshot
    state.history ??= {}
    for (const row of snapshot.rows) {
      const id = key(scope.account, scope.shop, row.offerId)
      const entries = state.history[id] ??= []
      const point = { at: snapshot.syncedAt, price: row.price, stock: row.stock, promo: promo.id, status: row.status }
      if (entries.at(-1)?.at.slice(0, 10) === point.at.slice(0, 10) && entries.at(-1)?.promo === promo.id) entries.pop()
      entries.push(point)
      if (entries.length > 180) entries.shift()
    }
    reportCache = undefined
    if (!event.sender.isDestroyed()) event.sender.send('market:progress', 'Сопоставляем товары и рассчитываем экономику…')
    await saveAutomatic(state, scope, promo.id)
    return report(state, scope, promo.id)
  })
  async function syncOzon() {
    const state = await store.data()
    let catalog
    try { catalog = await ozon.readCatalog() } catch {
      throw describe('Не удалось загрузить каталог Ozon. Проверьте подключение в «Поставки Ozon FBO» и права ключа на чтение каталога и цен.')
    }
    updateOzon(state, catalog.clientId, catalog.products)
    await saveData(state)
    return state.ozon.syncedAt
  }
  handle('sales', async (input, event) => {
    const scope = await scopeFor(input)
    const state = await store.data()
    const days = Number(input.days)
    if (!Number.isInteger(days) || days < 90 || days > 365) throw describe('Выберите глубину истории от 90 до 365 дней.')
    const { loadSales } = require('./sales.cjs')
    const sales = await loadSales(createMarketClient(scope.token), scope, days, (current, total) => {
      if (!event.sender.isDestroyed()) event.sender.send('market:progress', 'Загружаем заказы · ' + current + ' из ' + total)
    })
    state.sales ??= {}
    state.sales[shopKey(scope)] = sales
    await saveData(state)
    return { at: sales.at, from: sales.from, to: sales.to }
  })
  handle('sync-ozon', async (input) => {
    const at = await syncOzon()
    if (input.account && input.shop && input.promo) {
      const scope = await scopeFor(input)
      await saveAutomatic(await store.data(), scope, input.promo)
    }
    return at
  })
  async function productContext(input) {
    const scope = await scopeFor(input)
    const state = await store.data()
    const snapshot = state.snapshots?.[snapshotKey(scope, input.promo)]
    const row = snapshot?.rows.find(({ offerId }) => offerId === input.offerId)
    if (!row) throw describe('Сначала загрузите товар акции.')
    return { state, scope, row, id: key(scope.account, scope.business, row.offerId) }
  }
  handle('search-ozon', async ({ query }) => {
    const state = await store.data()
    const words = typeof query === 'string' ? query.trim().toLocaleLowerCase('ru').slice(0, 200).split(/\s+/).filter(Boolean) : []
    if (!words.length) return []
    return (state.ozon?.products ?? []).filter((item) => {
      const haystack = [item.name, item.offerId, item.sku, ...item.barcodes].join(' ').toLocaleLowerCase('ru')
      return words.every((word) => haystack.includes(word))
    }).slice(0, 30).map(({ id, name, offerId, sku, cost, image }) => ({ id, name, offerId, sku, cost, image }))
  })
  handle('link', async (input) => {
    const { state, row, id } = await productContext(input)
    state.links ??= {}
    const previous = state.links[id]
    if (!input.ozonId) {
      state.links[id] = { rejected: true }
    } else {
      const selected = state.ozon?.products.find(({ id }) => id === input.ozonId)
      if (!selected) throw describe('Выберите товар из каталога Ozon.')
      const link = { ozonId: selected.id, clientId: state.ozon.clientId, automatic: false,
        marketSignature: signature(row), ozonSignature: signature(selected), confirmedAt: now() }
      if (!matchProduct(row, [selected], link).product) {
        throw describe('Связь не сохранена. Проверьте различия в характеристиках товаров.')
      }
      state.links[id] = link
    }
    state.linkHistory ??= []
    state.linkHistory.push({ id, from: previous?.ozonId, to: state.links[id].ozonId, at: now() })
    await saveData(state)
    return true
  })
  handle('details', async (input) => {
    const { state, scope, row } = await productContext(input)
    const sales = state.sales?.[shopKey(scope)]?.byOffer?.[row.offerId]
    return { observations: state.history?.[key(scope.account, scope.shop, row.offerId)] ?? [],
      sales: Array.isArray(sales) ? sales.slice(-30) : [] }
  })
  handle('forecast', async (input) => {
    const { state, scope } = await productContext(input)
    const row = report(state, scope, input.promo)?.rows.find(({ offerId }) => offerId === input.offerId)
    const growth = (Array.isArray(input.growth) ? input.growth : []).map((value) =>
      typeof value === 'string' && /^-?\d{1,4}(?:[.,]\d{1,2})?$/.test(value) ? Number(value.replace(',', '.')) : NaN)
    if (growth.length !== 3 || growth.some((value, index) => !Number.isFinite(value) || value < -100 || value > 1000 ||
      index && value < growth[index - 1])) throw describe('Введите три значения роста по возрастанию, от −100 до 1000%.')
    const salesAt = state.sales?.[shopKey(scope)]?.at
    if (!row?.sales?.windows?.[30]?.delivered || row.sales.windows[30].uncertain || row.stale ||
      !(Date.now() - Date.parse(salesAt) < 3 * 86400000)) {
      throw describe('Для сценария нужны полная история доставленных товаров за 30 дней и актуальная себестоимость.')
    }
    const { estimateScenario } = require('./sales.cjs')
    return row.economics.scenarios.map((tier) => ({
      title: tier.title, results: growth.map((value) => estimateScenario(row.sales, row.stock, row.economics.base, tier.unit, value))
    }))
  })
  handle('profile', async (input) => {
    const { state, scope, row, id } = await productContext(input)
    const rate = cents(input.rate)
    const fixed = cents(input.fixed)
    const cost = cents(input.cost)
    if ((input.rate || input.fixed) && (rate === null || rate >= 10000 || fixed === null)) {
      throw describe('Введите процент расходов от 0 до 99,99 и сумму расходов в рублях.')
    }
    if (input.cost && !cost) throw describe('Себестоимость должна быть больше нуля.')
    state.financial ??= {}
    state.manual ??= {}
    const financialId = key(scope.account, scope.shop, row.offerId)
    state.financial[financialId] = { rate, fixed, excluded: input.excluded === true }
    if (cost && state.manual[id]?.cost !== cost) state.manual[id] = { cost, changedAt: now() }
    if (!cost) delete state.manual[id]
    await saveData(state)
    return true
  })
  handle('limits', async (input) => {
    const scope = await scopeFor(input)
    const unit = cents(input.unit)
    const margin = cents(input.margin)
    const discount = cents(input.discount)
    const stock = /^\d{1,8}$/.test(input.stock) ? Number(input.stock) : null
    if ([unit, margin, discount, stock].includes(null) || margin >= 10000 || discount > 10000) {
      throw describe('Проверьте ограничения прибыли, маржи, скидки и остатка.')
    }
    const state = await store.data()
    state.limits ??= {}
    state.limits[shopKey(scope)] = { unit, margin: margin / 100, discount: discount / 100, stock }
    await saveData(state)
    return true
  })
  handle('matching-rules', async (input) => {
    const state = await store.data()
    if (!input.save) return state.matchRules ?? { review: 80, auto: 95, interval: 24 }
    const review = Number(input.review)
    const auto = Number(input.auto)
    const interval = Number(input.interval)
    if (!Number.isInteger(review) || review < 1 || review > 100 || !Number.isInteger(auto) ||
      auto < review || auto > 100 || !Number.isInteger(interval) || interval < 1 || interval > 168) {
      throw describe('Проверьте пороги сопоставления и интервал от 1 до 168 часов.')
    }
    state.matchRules = { review, auto, interval }
    await saveData(state)
    return state.matchRules
  })
  async function checkPromo(scope, promoId, action) {
    const promo = (await loadPromos(createMarketClient(scope.token), scope)).find(({ id }) => id === promoId)
    if (!promo?.bestseller || !(Date.parse(promo.to) > Date.now()) ||
      action === 'upsert' && !(Date.parse(promo.deadline) > Date.now())) {
      throw describe('Маркет не подтвердил, что участие в этой акции «Бестселлеры» ещё можно изменить.')
    }
    return promo
  }
  handle('dry-run', async (input, event) => {
    const scope = await scopeFor(input)
    const state = await store.data()
    const before = report(state, scope, input.promo)
    if (!before) throw describe('Сначала синхронизируйте товары акции.')
    const requested = Array.isArray(input.offerIds) ? input.offerIds.filter((id) => typeof id === 'string') : []
    if (!requested.length || requested.length > 10000) throw describe('Выберите товары для предварительной проверки.')
    const action = input.action === 'remove' ? 'remove' : 'upsert'
    const promo = await checkPromo(scope, input.promo, action)
    const keep = new Set(requested)
    const fresh = await fetchSnapshot(scope, promo, event)
    const selected = buildRows(state, scope, { ...fresh, rows: fresh.rows.filter(({ offerId }) => keep.has(offerId)) })
    const { previewActions } = require('./dry-run.cjs')
    const rows = previewActions(before.rows, selected, requested, action)
    const id = randomUUID()
    state.dryRuns ??= []
    state.dryRuns.push({ id, account: scope.account, shop: scope.shop, promo: promo.id, at: now(), action, rows })
    state.dryRuns = state.dryRuns.slice(-30)
    await saveData(state)
    return { id, action, rows }
  })
  handle('apply-participation', async (input, event) => {
    const scope = await scopeFor(input)
    const state = await store.data()
    const preview = state.dryRuns?.find((item) => item.id === input.id && item.account === scope.account &&
      item.shop === scope.shop && item.promo === input.promo)
    if (!preview || preview.finished || !(Date.now() - Date.parse(preview.at) < 10 * 60000)) {
      throw describe('Предварительная проверка устарела. Запустите Dry Run снова.')
    }
    const plan = preview.rows.filter(({ ready }) => ready)
    if (!plan.length || plan.length > 100) throw describe('Подтвердите от 1 до 100 готовых позиций за одну операцию.')
    const parent = BrowserWindow.fromWebContents(event.sender)
    if (!parent) throw describe('Не найдено окно подтверждения.')
    const remove = preview.action === 'remove'
    const confirmation = await dialog.showMessageBox(parent, {
      type: 'question', buttons: ['Отмена', 'Подтвердить'], defaultId: 0, cancelId: 0,
      title: 'Подтверждение участия в акции',
      message: remove ? 'Исключить товары из акции Яндекс Маркета?' : 'Отправить изменения участия в Яндекс Маркет?',
      detail: plan.length + ' позиций · ' + (remove ? 'Исключение из акции' : 'Текущая цена не снижается')
    })
    if (confirmation.response !== 1) return null
    const promo = await checkPromo(scope, preview.promo, preview.action)
    const fresh = await fetchSnapshot(scope, promo, event)
    const ids = new Set(plan.map(({ offerId }) => offerId))
    const rows = buildRows(state, scope, { ...fresh, rows: fresh.rows.filter(({ offerId }) => ids.has(offerId)) })
    const { previewActions } = require('./dry-run.cjs')
    const { applyParticipation, unchangedPlan } = require('./participation.cjs')
    const current = previewActions(report(state, scope, promo.id)?.rows ?? [], rows, [...ids], preview.action)
    if (!unchangedPlan(plan, current)) throw describe('Условия изменились после проверки. Заново синхронизируйте товары и запустите Dry Run.')
    preview.finished = now()
    state.actions ??= []
    const audit = { id: preview.id, account: scope.account, shop: scope.shop, promo: promo.id,
      action: preview.action, at: preview.finished, pending: true, offerIds: [...ids] }
    state.actions.push(audit)
    state.actions = state.actions.slice(-100)
    await saveData(state)
    const result = await applyParticipation(createMarketClient(scope.token), scope, promo.id, preview.action, plan)
    Object.assign(audit, { pending: false, results: result, confirmedAt: now() })
    await saveData(state)
    return result
  })
  handle('participation-log', async (input) => {
    const scope = await scopeFor(input)
    const state = await store.data()
    return (state.actions ?? []).filter(({ account, shop }) => account === scope.account && shop === scope.shop).reverse()
  })
  handle('reports', async (input) => {
    const scope = await scopeFor(input)
    const state = await store.data()
    return state.reports?.[shopKey(scope)] ?? []
  })
  handle('start-report', async (input) => {
    const scope = await scopeFor(input)
    const { reportNames, reportPeriod } = require('./reports.cjs')
    if (!Object.hasOwn(reportNames, input.kind) || !reportPeriod(input.from, input.to)) {
      throw describe('Выберите тип отчёта и корректный период до 365 дней.')
    }
    const state = await store.data()
    const result = await createMarketClient(scope.token).generateReport(input.kind, {
      businessId: Number(scope.business), campaignIds: [Number(scope.shop)], dateFrom: input.from, dateTo: input.to
    })
    if (typeof result.reportId !== 'string' || !result.reportId) throw describe('Маркет не вернул идентификатор отчёта.')
    const report = { id: result.reportId, type: input.kind, from: input.from, to: input.to, at: now(), status: 'PENDING' }
    state.reports ??= {}
    state.reports[shopKey(scope)] = [report, ...(state.reports[shopKey(scope)] ?? []).filter(({ id }) => id !== report.id)].slice(0, 20)
    await saveData(state)
    return report
  })
  handle('report-status', async (input, event) => {
    const scope = await scopeFor(input)
    const state = await store.data()
    const report = state.reports?.[shopKey(scope)]?.find(({ id }) => id === input.id)
    if (!report) throw describe('Отчёт выбранного магазина не найден.')
    const info = await createMarketClient(scope.token).reportInfo(report.id)
    report.status = info.subStatus === 'NO_DATA' ? 'NO_DATA' : info.status
    await saveData(state)
    if (input.save && report.status === 'DONE' && typeof info.file === 'string') {
      const { downloadReport, reportNames } = require('./reports.cjs')
      const options = { defaultPath: reportNames[report.type] + ' ' + report.from + ' — ' + report.to + '.xlsx',
        filters: [{ name: 'Excel', extensions: ['xlsx'] }] }
      const win = BrowserWindow.fromWebContents(event.sender)
      const result = await (win ? dialog.showSaveDialog(win, options) : dialog.showSaveDialog(options))
      if (!result.canceled) {
        try { await downloadReport(info.file, result.filePath) } catch {
          throw describe('Не удалось скачать XLSX. Проверьте статус отчёта и повторите попытку.')
        }
        return { ...report, saved: true }
      }
    }
    return report
  })
  handle('export', async (input, event) => {
    const scope = await scopeFor(input)
    const state = await store.data()
    const snapshot = report(state, scope, input.promo)
    if (!snapshot) throw describe('Сначала загрузите товары акции.')
    const win = BrowserWindow.fromWebContents(event.sender)
    const options = { defaultPath: 'Анализ акций Яндекс Маркета.xlsx', filters: [{ name: 'Excel', extensions: ['xlsx'] }] }
    const result = await (win ? dialog.showSaveDialog(win, options) : dialog.showSaveDialog(options))
    if (result.canceled) return false
    const { writeMarketWorkbook } = require('./workbook.cjs')
    await writeMarketWorkbook(result.filePath, snapshot, state.promos?.[shopKey(scope)]?.find(({ id }) => id === input.promo))
    return true
  })

  // Only maintain costs once the user has initialized an Ozon catalog for the module.
  const refresh = setInterval(() => {
    queue = queue.then(async () => {
      try {
        const { ozon: saved, matchRules } = await store.data()
        const interval = (matchRules?.interval ?? 24) * 3600000
        if (saved && Date.now() - Date.parse(saved.syncedAt) >= interval) await syncOzon()
      } catch {
        // Keep the last successful data and rely on the age warning.
      }
    })
  }, 3600000)
  refresh.unref()
}

module.exports = { registerMarket }
