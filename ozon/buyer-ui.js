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
      : report.complete ? 'За три месяца заказов с таким префиксом не найдено.' : 'Среди загруженных отправлений совпадений пока нет.'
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
    get('progress-message').textContent = progress.stage === 'images' ? 'Загружаем фотографии товаров…'
      : 'Проверено отправлений ' + formatCount.format(progress.scanned) + ' · Совпадений ' + formatCount.format(progress.matched)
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
})()
