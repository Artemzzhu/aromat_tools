(() => {
  const api = window.ozonLost
  const get = (name) => document.getElementById('lost-' + name)
  if (!api || !get('form')) return
  const number = new Intl.NumberFormat('ru-RU')
  const date = new Intl.DateTimeFormat('ru-RU', { dateStyle: 'short' })
  const day = (value) => Number.isFinite(Date.parse(value)) ? date.format(new Date(value)) : '—'
  const counts = (value) => value == null ? '—' : number.format(value)
  const formatLocal = (d) => [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((part) => String(part).padStart(2, '0')).join('-')
  const today = new Date()
  const start = new Date(today)
  start.setDate(start.getDate() - 89)
  get('from').value = formatLocal(start)
  get('to').value = formatLocal(today)
  const size = 50
  let page = 0
  let report
  let financeByPosting
  let selectedRow

  const text = (tag, value) => Object.assign(document.createElement(tag), { textContent: value })
  const compensation = (row) => [...new Set(row.returns.map((entry) => entry.compensation).filter(Boolean))].join(', ')
  const matchingFinance = (row) => (financeByPosting.get(row.posting) ?? []).filter(({ sku }) => !sku || sku === row.sku)
  function dataRows(body, entries, columns, empty) {
    body.replaceChildren()
    for (const fields of entries) {
      const row = body.insertRow()
      for (const field of fields) row.insertCell().textContent = field
    }
    if (!entries.length) {
      const cell = body.insertRow().insertCell()
      cell.colSpan = columns
      cell.textContent = empty
    }
  }

  function detail(row) {
    selectedRow = row
    get('copy-status').textContent = ''
    get('detail-title').textContent = row.name || row.posting
    get('detail-summary').textContent = [row.scheme, row.posting, row.offerId, row.sku,
      row.handoff ? 'Передано ' + day(row.handoff) : '', row.cancellation, row.reason].filter(Boolean).join(' · ')
    dataRows(get('detail-returns'), row.returns.map((entry) => [entry.id, counts(entry.product?.quantity), entry.status,
      day(entry.date), entry.place, entry.compensation]), 6, 'Связанных возвратов нет.')
    dataRows(get('detail-finance'), matchingFinance(row).map((entry) => [entry.type, entry.sku || 'По отправлению',
      day(entry.date), [entry.amount, entry.currency].filter(Boolean).join(' ')]), 4, 'Подходящих начислений в загруженных данных нет.')
    get('detail').showModal()
  }

  function supportPosition(row, includeCounts = false) {
    return [
      row.scheme + ' · Отправление ' + row.posting + (row.date ? ' · ' + day(row.date) : ''),
      [row.name, row.offerId && 'Артикул ' + row.offerId, row.sku && 'SKU ' + row.sku].filter(Boolean).join(' · '),
      includeCounts ? 'В отправлении ' + counts(row.sent) + ' · Возвращено ' + counts(row.returned) : '',
      'Под подозрением ' + counts(row.suspected) + ' шт. · Утрата подтверждена ' + counts(row.confirmed) + ' шт.',
      row.handoff ? 'Передано в доставку ' + day(row.handoff) : '',
      row.cancellation ? 'Причина отмены: ' + row.cancellation : '',
      row.reason,
      ...row.returns.map((entry) => ['Возврат ' + entry.id, counts(entry.product?.quantity) + ' шт.', entry.status,
        entry.date ? 'Статус от ' + day(entry.date) : '', entry.place, entry.compensation].filter(Boolean).join(' · '))
    ].filter(Boolean).join('\n')
  }

  get('copy').addEventListener('click', async () => {
    if (!selectedRow) return
    try {
      await navigator.clipboard.writeText(supportPosition(selectedRow, true))
      get('copy-status').textContent = 'Данные скопированы.'
    } catch { get('copy-status').textContent = 'Не удалось получить доступ к буферу обмена.' }
  })

  const flagged = (row) => row.suspected > 0 || row.confirmed > 0
  get('support').addEventListener('click', () => {
    const rows = report?.rows.filter(flagged)
    if (!rows?.length) return
    const { suspected, confirmed } = report.totals
    const sections = [
      'Тема: проверка задержанных возвратов и утраченных товаров Ozon FBS и FBO',
      'Здравствуйте! Прошу провести сверку по перечисленным ниже отправлениям за период с ' +
        day(report.from) + ' по ' + day(report.to) + '.',
      'Позиций ' + counts(rows.length) + ' · Под подозрением ' + counts(suspected) +
        ' шт. · Утрата подтверждена ' + counts(confirmed) + ' шт.',
      'По каждой позиции прошу сообщить дату последнего движения, местонахождение товара и количество. ' +
        'Если товар выдан продавцу или принят обратно на склад Ozon, прошу указать дату и документ, ' +
        'подтверждающий приёмку или выдачу. Если товар утрачен, прошу подтвердить количество ' +
        'и сообщить статус, сумму и дату начисления компенсации либо причину отказа.',
      ...rows.map((row, index) => (index + 1) + '. ' + supportPosition(row, true)),
      'Спасибо!'
    ]
    get('support-text').value = sections.join('\n\n')
    get('support-status').textContent = ''
    get('support-dialog').showModal()
  })

  get('support-copy').addEventListener('click', async () => {
    const field = get('support-text')
    try {
      await navigator.clipboard.writeText(field.value)
      get('support-status').textContent = 'Обращение скопировано.'
    } catch {
      field.focus()
      field.select()
      get('support-status').textContent = 'Текст выделен. Нажмите Ctrl+C, чтобы скопировать.'
    }
  })

  function displayRows() {
    if (!report) return
    const query = get('query').value.trim().toLocaleLowerCase('ru')
    const scheme = get('scheme').value
    const filter = get('filter').value
    const rows = report.rows.filter((row) =>
      (!scheme || scheme === row.scheme) && (filter === 'all' || (filter === 'review' ? row.checks : flagged(row))) &&
      [row.name, row.offerId, row.sku, row.posting].some((value) => value.toLocaleLowerCase('ru').includes(query)))
    const pages = Math.max(1, Math.ceil(rows.length / size))
    page = Math.min(page, pages - 1)
    const body = get('rows')
    body.replaceChildren()
    for (const row of rows.slice(page * size, (page + 1) * size)) {
      const line = body.insertRow()
      const posting = line.insertCell()
      const button = text('button', row.posting)
      button.type = 'button'
      button.className = 'ozon-product'
      button.addEventListener('click', () => detail(row))
      posting.append(button, text('small', row.scheme + ' · ' + day(row.date)))
      line.insertCell().append(text('span', row.name || '—'), text('small', [row.offerId, row.sku].filter(Boolean).join(' · ')))
      for (const value of [row.sent, row.returned, row.suspected, row.confirmed]) line.insertCell().textContent = counts(value)
      line.insertCell().textContent = row.reason || '—'
      line.insertCell().textContent = compensation(row) || (matchingFinance(row).length ? 'Есть начисления' : '—')
    }
    if (!rows.length) dataRows(body, [], 8, 'По выбранным условиям позиций нет.')
    get('page').textContent = (page + 1) + ' из ' + pages + ' · Позиций ' + counts(rows.length)
    get('prev').disabled = page === 0
    get('next').disabled = page + 1 >= pages
  }

  for (const field of ['query', 'scheme', 'filter']) get(field).addEventListener('input', () => { page = 0; displayRows() })
  get('prev').addEventListener('click', () => { page--; displayRows() })
  get('next').addEventListener('click', () => { page++; displayRows() })
  api.onProgress(({ stage, count }) => {
    get('status').textContent = stage + ' · ' + counts(count)
  })
  get('form').addEventListener('submit', async (event) => {
    event.preventDefault()
    if (get('load').disabled) return
    get('load').disabled = true
    get('export').disabled = true
    get('support').disabled = true
    get('results').hidden = true
    get('warnings').hidden = true
    get('status').textContent = 'Запрашиваем данные Ozon…'
    try {
      const result = await api.load({ from: get('from').value, to: get('to').value, delay: Number(get('delay').value) })
      if (!result.ok) throw new Error(result.message)
      report = result.data
      financeByPosting = new Map()
      for (const entry of report.finance) {
        const list = financeByPosting.get(entry.posting) ?? []
        list.push(entry)
        financeByPosting.set(entry.posting, list)
      }
      get('status').textContent = report.issues.length ? 'Сверка завершена с пропусками.' : 'Сверка завершена.'
      get('warning-title').textContent = 'Пропуски и ошибки · ' + counts(report.issues.length)
      get('issues').replaceChildren(...report.issues.slice(0, 100).map((item) => text('li', [item.stage, item.scope, item.reason].join(' · '))))
      get('warnings').hidden = !report.issues.length
      get('metrics').replaceChildren(...Object.entries({
        'Под подозрением, шт.': report.totals.suspected, 'Утрата подтверждена, шт.': report.totals.confirmed,
        'Требуют сверки, шт.': report.totals.checks,
        'Отправлений с заявкой на компенсацию': new Set(report.rows.filter((row) =>
          row.returns.some((entry) => entry.compensationCode === 'Sent')).map((row) => row.posting)).size,
        'Отправлений с начислениями': financeByPosting.size
      }).map(([label, count]) => text('strong', label + ' · ' + counts(count))))
      page = 0
      displayRows()
      get('results').hidden = false
      get('export').disabled = false
      get('support').disabled = !report.rows.some(flagged)
    } catch (error) {
      get('status').textContent = error.message || 'Не удалось сверить товары.'
    } finally { get('load').disabled = false }
  })
  get('export').addEventListener('click', async () => {
    if (get('export').disabled) return
    get('export').disabled = true
    try {
      const result = await api.export()
      if (!result.ok) throw new Error(result.message)
      if (result.data) get('status').textContent = 'Отчёт Excel сохранён.'
    } catch (error) { get('status').textContent = error.message } finally { get('export').disabled = false }
  })
})()
