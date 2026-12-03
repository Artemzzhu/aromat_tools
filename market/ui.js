(() => {
  const api = window.marketApi
  const get = (name) => document.getElementById('market-' + name)
  if (!api || !get('account')) return
  const root = document.getElementById('market')
  const pageSize = 50
  const number = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 })
  const date = (value) => value && Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleString('ru-RU') : '—'
  const value = (amount) => amount == null ? '—' : number.format(amount)
  const money = (amount) => amount == null ? '—' : value(amount / 100) + ' ₽'
  const percent = (amount) => amount == null ? '—' : value(amount) + ' %'
  const statuses = { AUTO: 'Автоучастие', PARTIALLY_AUTO: 'Частичное автоучастие', MANUAL: 'Участвует вручную',
    NOT_PARTICIPATING: 'Не участвует', RENEWED: 'Участие продлено' }
  const participant = (row) => row.status in statuses && row.status !== 'NOT_PARTICIPATING'
  const noDiscount = (row) => !row.stale && row.economics.scenarios.some((level) => level.eligible && level.promo === row.price)
  const missing = (row) => row.economics.base === null || row.stock === null || row.stale || !row.economics.scenarios.some((level) => level.threshold)
  const loss = (row) => row.economics.scenarios.some((level) => level.unit != null && level.unit <= 0)
  const titles = ['Лайт', 'Бестселлер', 'Супер', 'Топ']
  const columns = [
    ['photo', 'Фото'], ['name', 'Товар', (row) => row.name], ['offer', 'Артикул', (row) => row.offerId],
    ['price', 'Цена', (row) => money(row.price)], ['cost', 'Себестоимость', (row) => money(row.cost)],
    ['source', 'Источник', (row) => row.costSource || '—'], ['ozon', 'Артикул Ozon', (row) => row.ozonOffer ?? '—'],
    ['match', 'Сопоставление', (row) => row.matchStatus], ['at', 'Обновление себестоимости', (row) => date(row.costAt)],
    ['stock', 'Остаток', (row) => value(row.stock)],
    ['sold', 'Продажи за 30 дней', (row) => row.sales?.windows[30]?.uncertain ? 'Данные неполные' : value(row.sales?.windows[30]?.delivered)],
    ['cover', 'Запас, дней', (row) => value(row.sales?.stockDays)], ['status', 'Участие', (row) => statuses[row.status] ?? '—'],
    ['currentPromo', 'Акционная цена', (row) => money(row.promoPrice)],
    ...titles.map((title, index) => ['tier' + index, title, (row) => money(row.economics.scenarios[index].threshold)]),
    ['scenario', 'Сценарий', (row) => row.economics.best?.title ?? '—'],
    ['scenarioPrice', 'Цена сценария', (row) => money(row.economics.best?.promo)],
    ['discount', 'Скидка', (row) => percent(row.economics.best?.discount)],
    ['baseProfit', 'Прибыль/шт. без акции', (row) => money(row.economics.base)],
    ['promoProfit', 'Прибыль/шт. в акции', (row) => money(row.economics.best?.unit)],
    ['growth', 'Необходимый рост', (row) => percent(row.economics.best?.requiredGrowth)],
    ['reason', 'Оценка', (row) => row.economics.reason]
  ]
  const visible = new Set(columns.map(([key]) => key))
  const selected = new Set()
  let accounts = []
  let promos = []
  let snapshot
  let page = 0
  let busy = false
  let visited = false
  let deletePending = ''
  let currentItem
  let dryRows = []
  let dryPage = 0
  let dryId = ''

  const scope = () => ({ account: get('account').value, shop: get('shop').value, promo: get('promo').value })
  const itemScope = () => ({ ...scope(), offerId: currentItem })
  const option = (element, id, label) => element.add(new Option(label, id))
  function options(name, entries, blank, preferred) {
    const select = get(name)
    select.replaceChildren()
    if (!entries.length || blank) option(select, '', blank || 'Нет данных')
    for (const [id, label] of entries) option(select, id, label)
    if (entries.some(([id]) => id === preferred)) select.value = preferred
  }
  function text(tag, value) {
    const node = document.createElement(tag)
    node.textContent = value
    return node
  }
  function action(label, handler) {
    const button = text('button', label)
    button.type = 'button'
    button.className = 'secondary-action'
    button.addEventListener('click', handler)
    return button
  }
  function photo(url) {
    if (typeof url !== 'string') return null
    try {
      const parsed = new URL(url)
      if (parsed.protocol !== 'https:' || !/\.(?:yandex\.net|yandex\.ru|ozone\.ru)$/.test(parsed.hostname)) return null
      const image = document.createElement('img')
      image.className = 'market-photo'
      image.src = parsed.href
      image.alt = ''
      image.loading = 'lazy'
      image.referrerPolicy = 'no-referrer'
      image.addEventListener('error', () => image.remove())
      return image
    } catch { return null }
  }
  function setDisabled() {
    const selectedScope = scope()
    for (const name of ['account', 'shop', 'promo', 'settings', 'promos', 'sync', 'ozon', 'limits', 'export',
      'edit-account', 'check', 'save', 'delete', 'save-profile', 'ozon-search', 'unlink', 'save-limits']) {
      get(name).disabled = busy
    }
    get('shop').disabled ||= !selectedScope.account
    get('promo').disabled ||= !selectedScope.shop
    get('promos').disabled ||= !selectedScope.shop
    get('limits').disabled ||= !selectedScope.shop
    get('sync').disabled ||= !selectedScope.promo
    get('export').disabled ||= !snapshot
    get('dry-run').disabled = busy || !selected.size
    get('dry-remove').disabled = busy || !selected.size
    get('reports').disabled = busy || !selectedScope.shop
    get('report-start').disabled = busy
    get('sales-open').disabled = busy || !selectedScope.shop
    get('sales-start').disabled = busy
    get('estimate').disabled = busy
    get('log').disabled = busy || !selectedScope.shop
    get('apply').disabled = busy || !dryId || !dryRows.some(({ ready }) => ready) || dryRows.filter(({ ready }) => ready).length > 100
    get('match-rules').disabled = busy
    get('save-rules').disabled = busy
    get('delete').disabled ||= !get('edit-account').value
  }
  async function request(method, data) {
    const result = await api[method](data)
    if (!result.ok) throw new Error(result.error)
    return result.data
  }
  async function operate(messageId, progress, operation) {
    if (busy) return
    busy = true
    get(messageId).textContent = progress
    setDisabled()
    try { await operation() } catch (error) {
      get(messageId).textContent = error.message || 'Операцию не удалось завершить.'
    } finally {
      busy = false
      setDisabled()
    }
  }
  function filteredRows() {
    const query = get('query').value.trim().toLocaleLowerCase('ru')
    const filter = get('filter').value
    const sort = get('sort').value
    const criteria = {
      all: () => true, selected: (row) => selected.has(row.offerId), participating: participant, withoutDiscount: noDiscount,
      missing, loss, review: (row) => !row.ozonId
    }
    const metric = { price: (row) => row.price, stock: (row) => row.stock, profit: (row) => row.economics.base }
    return snapshot.rows.filter((row) => criteria[filter](row) && [row.name, row.offerId, row.sku]
      .some((field) => String(field ?? '').toLocaleLowerCase('ru').includes(query))).sort((a, b) => {
      const amount = metric[sort]
      return (amount ? (amount(b) ?? -Infinity) - (amount(a) ?? -Infinity) : 0) || a.name.localeCompare(b.name, 'ru')
    })
  }
  function renderRows() {
    get('results').hidden = !snapshot
    if (!snapshot) return
    const rows = filteredRows()
    const pages = Math.max(1, Math.ceil(rows.length / pageSize))
    page = Math.min(page, pages - 1)
    const shown = rows.slice(page * pageSize, (page + 1) * pageSize)
    const selectedColumns = columns.filter(([key]) => visible.has(key))
    const [header, body] = [get('header'), get('rows')]
    header.replaceChildren()
    body.replaceChildren()
    const rowHead = header.insertRow()
    const selectCell = text('th', '')
    const selectAll = document.createElement('input')
    selectAll.type = 'checkbox'
    selectAll.setAttribute('aria-label', 'Выбрать все товары по текущему фильтру')
    const checked = rows.filter((row) => selected.has(row.offerId)).length
    selectAll.checked = rows.length > 0 && checked === rows.length
    selectAll.indeterminate = checked > 0 && checked < rows.length
    selectAll.disabled = !rows.length
    selectAll.addEventListener('change', () => {
      for (const row of rows) {
        if (selectAll.checked) selected.add(row.offerId)
        else selected.delete(row.offerId)
      }
      renderRows()
      get('header').querySelector('input').focus()
    })
    selectCell.append(selectAll)
    rowHead.append(selectCell, ...selectedColumns.map(([, title]) => text('th', title)))
    const fragment = document.createDocumentFragment()
    for (const row of shown) {
      const line = document.createElement('tr')
      const checkbox = document.createElement('input')
      checkbox.type = 'checkbox'
      checkbox.checked = selected.has(row.offerId)
      checkbox.setAttribute('aria-label', row.name)
      line.dataset.selected = String(checkbox.checked)
      checkbox.addEventListener('change', () => {
        if (checkbox.checked) selected.add(row.offerId)
        else selected.delete(row.offerId)
        renderRows()
        Array.from(get('rows').querySelectorAll('input')).find((input) => input.getAttribute('aria-label') === row.name)?.focus()
      })
      line.insertCell().append(checkbox)
      for (const [key, , render] of selectedColumns) {
        const cell = line.insertCell()
        if (key === 'name') {
          cell.className = 'market-product'
          cell.append(action(row.name, () => openItem(row.offerId)))
        } else if (key === 'photo') {
          const image = photo(row.image)
          if (image) cell.append(image)
        } else cell.textContent = render(row)
      }
      fragment.append(line)
    }
    body.append(fragment)
    if (!shown.length) {
      const cell = body.insertRow().insertCell()
      cell.colSpan = selectedColumns.length + 1
      cell.textContent = 'По текущему фильтру товаров нет.'
    }
    get('prev').disabled = page === 0
    get('next').disabled = page + 1 >= pages
    get('page').textContent = (page + 1) + ' из ' + pages + ' · Товаров ' + value(rows.length)
    get('selection').textContent = 'Выбрано ' + value(selected.size)
    get('dry-run').disabled = busy || !selected.size
    get('dry-remove').disabled = busy || !selected.size
  }
  function renderReport(data) {
    snapshot = data
    renderRows()
    if (!data) return
    get('dates').textContent = 'Маркет · ' + date(data.syncedAt) + '   |   Ozon · ' + date(data.ozonAt) +
      '   |   Продажи · ' + date(data.salesAt)
    get('warning').textContent = data.warnings.join(' ')
    const rows = data.rows
    const cards = [['Доступно', rows.length], ['Участвуют', rows.filter(participant).length],
      ['Без снижения цены', rows.filter(noDiscount).length], ['Не хватает данных', rows.filter(missing).length],
      ['Есть убыточный уровень', rows.filter(loss).length]]
    get('stats').replaceChildren(...cards.map(([label, count]) => text('span', label + ' · ' + value(count))))
  }
  function setPromoInfo() {
    const promo = promos.find(({ id }) => id === scope().promo)
    const status = promo ? Date.parse(promo.from) > Date.now() ? 'Предстоящая'
      : Date.parse(promo.to) < Date.now() ? 'Завершена' : promo.from && promo.to ? 'Идёт' : 'Период неизвестен' : ''
    get('promo-info').textContent = promo ? [status, date(promo.from) + ' — ' + date(promo.to),
      promo.deadline ? 'Вход до ' + date(promo.deadline) : ''].filter(Boolean).join(' · ') : ''
  }
  async function loadReport(reset = false) {
    if (reset) {
      page = 0
      selected.clear()
      renderReport(null)
    }
    setPromoInfo()
    renderReport(scope().promo ? await request('cached', scope()) : null)
  }
  async function loadPromos(refresh) {
    const previous = get('promo').value
    promos = scope().shop ? await request('promos', { ...scope(), refresh }) : []
    options('promo', promos.map((promo) => [promo.id, (promo.bestseller ? 'Бестселлеры · ' : '') + (promo.name || promo.id)]),
      undefined, previous || promos.find((promo) => promo.bestseller)?.id)
    await loadReport(true)
    get('status').textContent = !scope().account ? 'Подключите кабинет Яндекс Маркета.'
      : !promos.length ? 'Загрузите список акций для выбранного магазина.' : snapshot ? '' : 'Синхронизируйте товары выбранной акции.'
  }
  async function refreshAccounts(preferred) {
    accounts = await request('accounts')
    options('account', accounts.map(({ id, name }) => [id, name]), undefined, preferred)
    await refreshShops()
  }
  async function refreshShops() {
    const account = accounts.find(({ id }) => id === scope().account)
    options('shop', (account?.shops ?? []).map(({ id, name, model }) => [id, [name, model, id].filter(Boolean).join(' · ')]),
      undefined, account?.campaignId)
    await loadPromos(false)
  }
  function editAccount(id) {
    const account = accounts.find((item) => item.id === id)
    get('name').value = account?.name ?? ''
    get('token').value = ''
    get('token').placeholder = account ? 'Токен сохранён' : 'Токен Яндекс Маркета'
    get('business').value = account?.businessId ?? ''
    get('campaign').value = account?.campaignId ?? ''
    get('model').value = account?.model ?? ''
    deletePending = ''
    get('delete').textContent = 'Удалить подключение'
    get('connection').textContent = account ? connectionInfo(account) : ''
    setDisabled()
  }
  function connectionInfo(account) {
    return 'Магазинов · ' + value(account.shops.length) + ' | Проверено · ' + date(account.connectionAt) +
      ' | Доступы · ' + (account.scopes.join(', ') || 'Маркет не указал разрешения')
  }
  const credentials = () => ({
    id: get('edit-account').value, name: get('name').value, token: get('token').value,
    businessId: get('business').value.trim(), campaignId: get('campaign').value.trim(), model: get('model').value
  })
  function renderMatches(items, search = false) {
    const list = get('matches')
    list.replaceChildren()
    if (!items.length) list.append(text('p', 'Подходящих товаров Ozon пока нет.'))
    for (const item of items) {
      const entry = document.createElement('div')
      const image = photo(item.image)
      if (image) entry.append(image)
      const explanation = [item.name, item.offerId, item.barcodes?.join(', '), item.score == null ? '' : value(item.score) + ' баллов',
        item.method, item.mismatches?.length ? 'Расходятся характеристики' : '',
        search ? (item.cost ?? '—') + ' ₽' : ''].filter(Boolean)
      entry.append(text('span', explanation.join(' · ')))
      const button = action('Подтвердить связь', () => changeLink(item.id))
      button.disabled = Boolean(item.mismatches?.length)
      entry.append(button)
      list.append(entry)
    }
  }
  function renderItem(row) {
    get('item-title').textContent = row.name
    get('item-summary').textContent = [row.offerId, row.matchStatus, row.ozonOffer, row.costSource,
      'Себестоимость ' + money(row.cost), row.ozonPrice == null ? '' : 'Цена Ozon ' + money(row.ozonPrice), row.costAt ? date(row.costAt) : '', row.economics.reason].filter(Boolean).join(' · ')
    get('item-metrics').textContent = 'Без акции ' + money(row.economics.base) + ' / шт. · Безубыточная цена ' +
      money(row.economics.breakEven) + ' · Минимальная цена ' + money(row.economics.floor)
    const scenarios = get('scenarios')
    scenarios.replaceChildren()
    for (const tier of row.economics.scenarios) {
      const line = scenarios.insertRow()
      for (const cell of [tier.title, money(tier.threshold), money(tier.promo), money(tier.unit), percent(tier.margin), percent(tier.requiredGrowth)]) {
        line.insertCell().textContent = cell
      }
    }
    get('cost').value = row.costSource === 'Вручную' ? row.cost / 100 : ''
    get('rate').value = row.financial?.rate != null ? row.financial.rate / 100 : ''
    get('fixed').value = row.financial?.fixed != null ? row.financial.fixed / 100 : ''
    get('exclude').checked = Boolean(row.financial?.excluded)
    renderMatches(row.candidates)
    get('estimates').replaceChildren()
    const windows = row.sales?.windows
    get('sales-summary').textContent = windows ? [7, 14, 30, 60, 90].map((days) => days + ' дн. · ' +
      (windows[days]?.uncertain ? 'неполные статусы' : windows[days] ? value(windows[days].delivered / days) + ' шт./день' : '—')).join(' | ')
      : 'Загрузите историю по магазину.'

  }
  async function itemHistory(row) {
    const history = await request('details', itemScope())
    const points = history.observations.slice(-14).reverse().map((entry) => date(entry.at) + ' · Цена ' + money(entry.price) +
      ' · Остаток ' + value(entry.stock) + ' · ' + (statuses[entry.status] ?? '—'))
    const costs = [...row.costHistory].reverse().map((entry) => date(entry.detectedAt) + ' · Ozon ' +
      money(entry.before) + ' → ' + money(entry.after))
    const orders = [...history.sales].reverse().map(([day, counts]) => day + ' · Заказано ' +
      value(counts.ordered) + ' · Доставлено ' + value(counts.delivered) + ' · Отменено ' + value(counts.cancelled) +
      ' · Возвращено ' + value(counts.returned) + (counts.uncertain ? ' · Неясный статус ' + value(counts.uncertain) : ''))
    get('history').replaceChildren(...[...points, ...costs, ...orders].map((point) => text('p', point)))
  }
  function openItem(offerId) {
    if (busy) return
    currentItem = offerId
    get('ozon-query').value = ''
    get('history').replaceChildren()
    const row = snapshot.rows.find((item) => item.offerId === offerId)
    renderItem(row)
    get('item-dialog').showModal()
    operate('item-message', '', () => itemHistory(row))
  }
  async function refreshItem() {
    await loadReport()
    const row = snapshot.rows.find(({ offerId }) => offerId === currentItem)
    renderItem(row)
    await itemHistory(row)
  }
  function changeLink(ozonId) {
    operate('item-message', 'Сохраняем связь…', async () => {
      await request('link', { ...itemScope(), ozonId })
      await refreshItem()
      get('item-message').textContent = ozonId ? 'Связь сохранена.' : 'Связь отключена.'
    })
  }
  const click = (button, handler) => get(button).addEventListener('click', handler)
  const change = (field, handler) => get(field).addEventListener('change', handler)
  const mainAction = (progress, handler) => () => operate('status', progress, handler)
  root.querySelectorAll('[data-market-close]').forEach((button) => {
    button.addEventListener('click', () => { if (!busy) button.closest('dialog').close() })
  })
  root.querySelectorAll('dialog').forEach((dialog) => {
    dialog.addEventListener('cancel', (event) => { if (busy) event.preventDefault() })
  })
  get('credentials').addEventListener('submit', (event) => event.preventDefault())
  get('account-dialog').addEventListener('close', () => { get('token').value = '' })
  document.addEventListener('screen-changed', (event) => {
    if (event.detail !== 'market' || visited) return
    visited = true
    operate('status', 'Читаем подключения…', () => refreshAccounts())
  })
  api.onProgress((message) => { get('status').textContent = message })
  change('account', mainAction('', refreshShops))
  change('shop', mainAction('', () => loadPromos(false)))
  change('promo', mainAction('', () => loadReport(true)))
  click('promos', mainAction('Загружаем акции…', () => loadPromos(true)))
  click('sync', mainAction('Синхронизируем товары…', async () => {
    renderReport(await request('sync', scope()))
    get('status').textContent = 'Товары обновлены.'
  }))
  click('ozon', mainAction('Загружаем каталог и себестоимость Ozon…', async () => {
    const at = await request('syncOzon', scope())
    await loadReport()
    get('status').textContent = 'Каталог Ozon обновлён · ' + date(at)
  }))
  click('export', mainAction('', async () => {
    if (await request('export', scope())) get('status').textContent = 'Отчёт Excel сохранён.'
  }))
  const reportNames = { orders: 'По заказам', services: 'По услугам Маркета' }
  const reportStates = { PENDING: 'В очереди', PROCESSING: 'Формируется', DONE: 'Готов', FAILED: 'Ошибка', NO_DATA: 'Нет данных' }
  let reports = []
  let reportTimer
  function renderReports() {
    const body = get('reports-list')
    body.replaceChildren()
    for (const report of reports) {
      const row = body.insertRow()
      for (const cell of [reportNames[report.type], report.from + ' — ' + report.to, reportStates[report.status] ?? 'Неизвестно']) {
        row.insertCell().textContent = cell
      }
      const save = report.status === 'DONE'
      row.insertCell().append(action(save ? 'Скачать XLSX' : 'Проверить статус', () => updateReport(report, save)))
    }
  }
  function scheduleReports() {
    clearTimeout(reportTimer)
    const next = reports.find(({ status }) => status === 'PENDING' || status === 'PROCESSING')
    if (!next || !get('reports-dialog').open) return
    reportTimer = setTimeout(() => {
      if (busy) scheduleReports()
      else updateReport(next, false)
    }, 10000)
  }
  function updateReport(report, save) {
    operate('reports-message', 'Запрашиваем статус отчёта…', async () => {
      const result = await request('reportStatus', { ...scope(), id: report.id, save })
      reports = reports.map((item) => item.id === report.id ? result : item)
      renderReports()
      scheduleReports()
      get('reports-message').textContent = result.saved ? 'Файл сохранён.' : ''
    })
  }
  click('reports', () => {
    const today = new Date()
    get('report-to').value ||= today.toISOString().slice(0, 10)
    get('report-from').value ||= new Date(today.getTime() - 89 * 86400000).toISOString().slice(0, 10)
    get('reports-dialog').showModal()
    operate('reports-message', 'Читаем список отчётов…', async () => {
      reports = await request('reports', scope())
      renderReports()
      scheduleReports()
      get('reports-message').textContent = ''
    })
  })
  get('reports-dialog').addEventListener('close', () => clearTimeout(reportTimer))
  click('report-start', () => operate('reports-message', 'Отправляем запрос на формирование XLSX…', async () => {
    const report = await request('startReport', { ...scope(), kind: get('report-type').value, from: get('report-from').value,
      to: get('report-to').value })
    reports = [report, ...reports.filter(({ id }) => id !== report.id)].slice(0, 20)
    renderReports()
    scheduleReports()
    get('reports-message').textContent = 'Отчёт заказан.'
  }))
  click('sales-open', () => {
    get('sales-message').textContent = snapshot?.salesAt ? 'Последняя загрузка · ' + date(snapshot.salesAt) : ''
    get('sales-dialog').showModal()
  })
  click('sales-start', () => operate('sales-message', 'Загружаем заказы…', async () => {
    const result = await request('sales', { ...scope(), days: get('sales-days').value.trim() })
    await loadReport()
    get('sales-dialog').close()
    get('status').textContent = 'История продаж обновлена · ' + date(result.at)
  }))
  click('estimate', () => operate('item-message', '', async () => {
    const results = await request('forecast', { ...itemScope(), growth: ['low', 'mid', 'high']
      .map((key) => get('growth-' + key).value.trim()) })
    const body = get('estimates')
    body.replaceChildren()
    for (const tier of results) {
      const row = body.insertRow()
      const required = tier.results[0]?.required
      const cells = [tier.title, value(required), ...tier.results.map((result) => result
        ? value(result.quantity) + ' шт. · ' + money(result.incremental) : '—')]
      for (const cell of cells) row.insertCell().textContent = cell
    }
    get('item-message').textContent = 'В сценариях показано изменение прибыли за 30 дней относительно обычной цены.'
  }))
  click('match-rules', () => {
    get('rules-dialog').showModal()
    operate('rules-message', '', async () => {
      const rules = await request('matchingRules', {})
      get('match-review').value = rules.review
      get('match-auto').value = rules.auto
      get('ozon-interval').value = rules.interval
    })
  })
  click('save-rules', () => operate('rules-message', 'Сохраняем…', async () => {
    await request('matchingRules', { save: true, review: get('match-review').value,
      auto: get('match-auto').value, interval: get('ozon-interval').value })
    await loadReport()
    get('rules-dialog').close()
  }))
  function renderDryRun() {
    const body = get('dry-rows')
    body.replaceChildren()
    const count = Math.max(1, Math.ceil(dryRows.length / pageSize))
    for (const item of dryRows.slice(dryPage * pageSize, (dryPage + 1) * pageSize)) {
      const row = body.insertRow()
      for (const cell of [item.name, item.level ?? '—', money(item.price), money(item.unit), item.reason]) row.insertCell().textContent = cell
    }
    get('dry-page').textContent = (dryPage + 1) + ' из ' + count
    get('dry-prev').disabled = dryPage === 0
    get('dry-next').disabled = dryPage + 1 >= count
  }
  const dryRun = (action) => mainAction('Проверяем актуальные пороги и цены…', async () => {
    const run = await request('dryRun', { ...scope(), offerIds: [...selected], action })
    dryId = run.id
    dryRows = run.rows
    const ready = dryRows.filter((item) => item.ready).length
    get('dry-message').textContent = ready > 100 ? 'Выберите не более 100 готовых позиций за операцию.'
      : 'Готово к подтверждению · ' + value(ready)
    dryPage = 0
    renderDryRun()
    get('status').textContent = 'Предварительная проверка завершена.'
    get('dry-dialog').showModal()
  })
  click('dry-run', dryRun('upsert'))
  click('dry-remove', dryRun('remove'))
  const actionResult = (item) => [item.status, item.rejected, ...(item.warnings ?? [])].filter(Boolean).join(' · ')
  click('apply', () => operate('dry-message', 'Проверяем условия перед изменением…', async () => {
    const result = await request('applyParticipation', { ...scope(), id: dryId })
    if (!result) {
      get('dry-message').textContent = 'Действие отменено.'
      return
    }
    dryId = ''
    dryRows = result.map((item) => ({ ...item, reason: actionResult(item) }))
    dryPage = 0
    renderDryRun()
    get('dry-message').textContent = 'Маркет подтвердил · ' + value(result.filter((item) => item.status === 'Подтверждено Маркетом').length) +
      ' из ' + value(result.length)
    try {
      renderReport(await request('sync', scope()))
      get('status').textContent = 'Таблица обновлена после операции.'
    } catch {
      get('status').textContent = 'Результаты операции есть в журнале. Таблицу пока не удалось обновить.'
    }
  }))
  click('log', () => {
    get('log-dialog').showModal()
    operate('log-message', 'Читаем журнал…', async () => {
      const records = await request('participationLog', scope())
      get('log-list').replaceChildren(...records.map((record) => {
        const entry = document.createElement('details')
        entry.append(text('summary', date(record.at) + ' · ' + (record.action === 'remove' ? 'Исключение' : 'Участие') + ' · ' + record.promo))
        if (record.pending) entry.append(text('p', 'После запроса результат не был сохранён. Проверьте текущее участие в акции.'))
        for (const item of record.results ?? []) entry.append(text('p', item.offerId + ' · ' + actionResult(item)))
        return entry
      }))
      get('log-message').textContent = records.length ? '' : 'Операций пока нет.'
    })
  })
  click('dry-prev', () => { dryPage--; renderDryRun() })
  click('dry-next', () => { dryPage++; renderDryRun() })
  click('settings', () => {
    options('edit-account', accounts.map(({ id, name }) => [id, name]), 'Новое подключение', scope().account)
    editAccount(get('edit-account').value)
    get('account-dialog').showModal()
  })
  change('edit-account', () => editAccount(get('edit-account').value))
  click('check', () => operate('connection', 'Проверяем токен…', async () => {
    get('connection').textContent = connectionInfo(await request('check', credentials()))
  }))
  click('save', () => operate('connection', 'Проверяем и сохраняем…', async () => {
    const saved = await request('saveAccount', credentials())
    await refreshAccounts(saved.id)
    get('account-dialog').close()
  }))
  click('delete', () => {
    const id = get('edit-account').value
    if (deletePending !== id) {
      deletePending = id
      get('delete').textContent = 'Подтвердить удаление'
      return
    }
    operate('connection', 'Удаляем подключение…', async () => {
      await request('deleteAccount', { id })
      await refreshAccounts()
      get('account-dialog').close()
    })
  })
  click('limits', () => {
    const limits = snapshot?.limits ?? { unit: 0, margin: 0, discount: 100, stock: 1 }
    get('min-unit').value = limits.unit / 100
    get('min-margin').value = limits.margin
    get('max-discount').value = limits.discount
    get('min-stock').value = limits.stock
    get('limits-message').textContent = ''
    get('limits-dialog').showModal()
  })
  click('save-limits', () => operate('limits-message', 'Сохраняем…', async () => {
    await request('limits', { ...scope(), unit: get('min-unit').value.trim(), margin: get('min-margin').value.trim(),
      discount: get('max-discount').value.trim(), stock: get('min-stock').value.trim() })
    await loadReport()
    get('limits-dialog').close()
  }))
  click('ozon-search', () => operate('item-message', 'Ищем в каталоге Ozon…', async () => {
    renderMatches(await request('searchOzon', { query: get('ozon-query').value }), true)
    get('item-message').textContent = ''
  }))
  get('ozon-query').addEventListener('keydown', (event) => { if (event.key === 'Enter') get('ozon-search').click() })
  click('unlink', () => changeLink(null))
  click('save-profile', () => operate('item-message', 'Сохраняем расходы…', async () => {
    await request('profile', { ...itemScope(), cost: get('cost').value.trim(), rate: get('rate').value.trim(),
      fixed: get('fixed').value.trim(), excluded: get('exclude').checked })
    await refreshItem()
    get('item-message').textContent = 'Расчёт обновлён.'
  }))
  click('prev', () => { page--; renderRows() })
  click('next', () => { page++; renderRows() })
  get('query').addEventListener('input', () => { page = 0; renderRows() })
  for (const name of ['filter', 'sort']) change(name, () => { page = 0; renderRows() })
  for (const [key, title] of columns) {
    if (key === 'name') continue
    const label = text('label', title)
    const checkbox = document.createElement('input')
    checkbox.type = 'checkbox'
    checkbox.checked = true
    checkbox.addEventListener('change', () => {
      if (checkbox.checked) visible.add(key)
      else visible.delete(key)
      renderRows()
    })
    label.prepend(checkbox)
    get('column-options').append(label)
  }
  setDisabled()
})()
