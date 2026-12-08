(() => {
  const api = window.ozonBuyer
  const get = (name) => document.getElementById('buyer-' + name)
  const form = get('form')
  if (!api || !form) return
  const input = get('number')
  const rows = get('rows')
  const formatDate = new Intl.DateTimeFormat('ru-RU', { dateStyle: 'medium' })
  const formatCount = new Intl.NumberFormat('ru-RU')
  const date = (timestamp) => timestamp ? formatDate.format(new Date(timestamp)) : '—'

  function render(report) {
    const orders = new Set(report.postings.map((item) => item.orderNumber || item.postingNumber)).size
    const count = report.postings.length
    get('status').textContent = count
      ? 'Номера с префиксом ' + report.prefix + ' · Заказов ' + formatCount.format(orders) + ' · Отправлений ' + formatCount.format(count)
      : report.complete ? 'За последние 12 месяцев заказов с таким префиксом не найдено.' : 'Среди загруженных отправлений совпадений пока нет.'
    const warnings = []
    if (!report.complete) warnings.push(report.interrupted ? 'Ozon прервал загрузку. Показаны совпадения из уже загруженных страниц.'
      : 'Ozon не вернул все страницы. Результат поиска неполный.')
    if (report.imageWarning) warnings.push('Часть фотографий не удалось загрузить из каталога Ozon.')
    get('warning').textContent = warnings.join(' ')
    get('warning').hidden = !warnings.length
    get('period').textContent = 'Период с ' + date(report.period.since) + ' по ' + date(report.period.to) +
      ' · Дата начала обработки отправления'
    const fragment = document.createDocumentFragment()
    for (const posting of report.postings) {
      const products = posting.products.length ? posting.products : [{}]
      for (const product of products) {
        const row = document.createElement('tr')
        row.insertCell().textContent = date(posting.date)
        const order = row.insertCell()
        order.textContent = posting.orderNumber || '—'
        const postingNumber = document.createElement('small')
        postingNumber.textContent = posting.postingNumber
        postingNumber.title = 'Номер отправления'
        order.append(postingNumber)
        row.insertCell().textContent = posting.status
        const title = row.insertCell()
        title.textContent = product.name || 'Товар не указан'
        if (product.quantity > 1) {
          const quantity = document.createElement('small')
          quantity.textContent = formatCount.format(product.quantity) + ' шт.'
          title.append(quantity)
        }
        const imageCell = row.insertCell()
        if (product.image) {
          const image = document.createElement('img')
          image.className = 'buyer-image'
          image.src = product.image
          image.alt = ''
          image.loading = 'lazy'
          image.referrerPolicy = 'no-referrer'
          image.addEventListener('error', () => { imageCell.textContent = '—' }, { once: true })
          imageCell.append(image)
        } else imageCell.textContent = '—'
        fragment.append(row)
      }
    }
    rows.replaceChildren(fragment)
    get('results').hidden = !count
  }

  api.onProgress((progress) => {
    if (progress.stage === 'annual') {
      get('annual-status').textContent = 'Проверено отправлений ' + formatCount.format(progress.scanned)
      return
    }
    get('progress-message').textContent = progress.stage === 'images' ? 'Загружаем фотографии товаров…'
      : (progress.cached ? 'Проверено новых отправлений ' : 'Проверено отправлений ') +
        formatCount.format(progress.scanned) + ' · Совпадений ' + formatCount.format(progress.matched)
  })
  form.addEventListener('submit', async (event) => {
    event.preventDefault()
    if (get('submit').disabled) return
    const value = input.value.trim()
    if (!/^\d{1,32}(?:-\d{1,20}-\d{1,12})?$/.test(value)) {
      get('status').textContent = 'Введите полный номер отправления или цифры до первого тире.'
      input.focus()
      return
    }
    input.disabled = true
    get('submit').disabled = true
    get('results').hidden = true
    get('warning').hidden = true
    get('status').textContent = ''
    rows.replaceChildren()
    get('progress').hidden = false
    get('progress-message').textContent = 'Запрашиваем отправления FBS…'
    try {
      const result = await api.search(value)
      if (!result.ok) {
        get('status').textContent = result.message
        return
      }
      render(result.data)
    } catch {
      get('status').textContent = 'Не удалось выполнить поиск. Повторите попытку.'
    } finally {
      get('progress').hidden = true
      get('submit').disabled = false
      input.disabled = false
    }
  })
  for (const tab of ['search', 'annual']) {
    get('tab-' + tab).addEventListener('click', () => {
      for (const name of ['search', 'annual']) {
        const selected = name === tab
        get(name + '-view').hidden = !selected
        get('tab-' + name).setAttribute('aria-pressed', String(selected))
        get('tab-' + name).className = selected ? 'print-action' : 'secondary-action'
      }
    })
  }

  const pageSize = 100
  const formatPercent = new Intl.NumberFormat('ru-RU', { style: 'percent', maximumFractionDigits: 1 })
  const orderedQuantity = ({ received, cancelled }) => received + cancelled
  const cancellationShare = (buyer) => orderedQuantity(buyer) ? buyer.cancelled / orderedQuantity(buyer) : null
  const cancelRate = (buyer) => {
    const share = cancellationShare(buyer)
    return share === null ? '—' : formatPercent.format(share)
  }
  const metrics = { quantity: orderedQuantity, cancellations: cancellationShare }
  const sortButtons = [...get('annual-view').querySelectorAll('[data-buyer-sort]')]
  let sortColumn = 'quantity'
  let sortDirection = -1
  let annualRows = []
  let currentPage = 0

  function sortAnnualRows() {
    const metric = metrics[sortColumn]
    annualRows.sort((left, right) => {
      const first = metric(left)
      const second = metric(right)
      const order = first === null || second === null
        ? Number(first === null) - Number(second === null)
        : sortDirection * (first - second)
      return order || left.prefix.localeCompare(right.prefix)
    })
    for (const button of sortButtons) {
      const header = button.closest('th')
      const selected = button.dataset.buyerSort === sortColumn
      if (selected) header.setAttribute('aria-sort', sortDirection === 1 ? 'ascending' : 'descending')
      else header.removeAttribute('aria-sort')
      button.querySelector('span').textContent = selected ? (sortDirection === 1 ? '↑' : '↓') : ''
    }
    currentPage = 0
    renderAnnualPage()
  }

  for (const button of sortButtons) {
    button.addEventListener('click', () => {
      const column = button.dataset.buyerSort
      sortDirection = sortColumn === column ? -sortDirection : column === 'quantity' ? -1 : 1
      sortColumn = column
      sortAnnualRows()
    })
  }

  function renderAnnualPage() {
    const pages = Math.ceil(annualRows.length / pageSize)
    const fragment = document.createDocumentFragment()
    for (const buyer of annualRows.slice(currentPage * pageSize, (currentPage + 1) * pageSize)) {
      const row = document.createElement('tr')
      row.insertCell().textContent = buyer.prefix
      row.insertCell().textContent = formatCount.format(orderedQuantity(buyer))
      const cancellations = row.insertCell()
      cancellations.textContent = cancelRate(buyer)
      const quantities = document.createElement('small')
      quantities.textContent = 'Получено ' + formatCount.format(buyer.received) + ' шт. · Отменено ' + formatCount.format(buyer.cancelled) + ' шт.'
      cancellations.append(quantities)
      row.insertCell().textContent = buyer.clusters.join(', ') || '—'
      fragment.append(row)
    }
    get('annual-rows').replaceChildren(fragment)
    get('annual-pages').hidden = pages <= 1
    get('annual-page').textContent = (currentPage + 1) + ' из ' + pages
    get('annual-prev').disabled = currentPage === 0
    get('annual-next').disabled = currentPage + 1 >= pages
  }
  get('annual-prev').addEventListener('click', () => { currentPage--; renderAnnualPage() })
  get('annual-next').addEventListener('click', () => { currentPage++; renderAnnualPage() })
  const loadAnnual = get('load-annual')
  loadAnnual.addEventListener('click', async () => {
    if (loadAnnual.disabled) return
    loadAnnual.disabled = true
    get('annual-results').hidden = true
    get('annual-summary').hidden = true
    get('annual-warning').hidden = true
    get('annual-status').textContent = 'Загружаем отправления FBS за 12 месяцев…'
    try {
      const result = await api.list()
      if (!result.ok) {
        get('annual-status').textContent = result.message
        return
      }
      const { period, rows, totals, complete, financialUnavailable, missingQuantities } = result.data
      annualRows = rows
      get('annual-status').textContent = rows.length ? 'Покупателей ' + formatCount.format(rows.length)
        : complete ? 'Покупателей с тремя и более заказами не найдено.' : 'Среди загруженных отправлений совпадений пока нет.'
      get('annual-rate').textContent = (complete ? 'Общий процент отмен товаров за 12 месяцев' : 'Процент отмен товаров по загруженным отправлениям') +
        ' · ' + cancelRate(totals)
      get('annual-counts').textContent = 'Получено ' + formatCount.format(totals.received) +
        ' шт. · Отменено ' + formatCount.format(totals.cancelled) + ' шт.'
      get('annual-summary').hidden = false
      const warnings = []
      if (!complete) warnings.push('Ozon вернул часть отправлений. Количество заказов и процент отмен могут измениться после полной загрузки.')
      if (missingQuantities) warnings.push('Для части товаров Ozon не указал количество. Количество и процент рассчитаны по доступным данным.')
      if (financialUnavailable) warnings.push('Ozon не предоставил финансовые данные для части запросов. Поле «Кластер получения» может быть неполным.')
      get('annual-warning').textContent = warnings.join(' ')
      get('annual-warning').hidden = !warnings.length
      get('annual-period').textContent = 'Период с ' + date(period.since) + ' по ' + date(period.to)
      sortAnnualRows()
      get('annual-results').hidden = !rows.length
    } catch {
      get('annual-status').textContent = 'Не удалось загрузить список покупателей. Повторите попытку.'
    } finally {
      loadAnnual.disabled = false
    }
  })
})()
