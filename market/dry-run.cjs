function previewActions(saved, fresh, offerIds, action = 'upsert') {
  const prior = new Map(saved.map((row) => [row.offerId, row]))
  const current = new Map(fresh.map((row) => [row.offerId, row]))
  return [...new Set(offerIds)].map((offerId) => {
    const row = current.get(offerId)
    const previous = prior.get(offerId)
    const result = { offerId, name: row?.name ?? previous?.name ?? offerId }
    const block = (reason) => ({ ...result, reason })
    if (!row || !previous) return block('Товар отсутствует в текущем составе акции')
    if (['AUTO', 'PARTIALLY_AUTO', 'RENEWED'].includes(row.status)) return block('Товар участвует автоматически')
    if (row.status !== 'NOT_PARTICIPATING' && row.status !== 'MANUAL') return block('Неизвестный статус участия')
    if (row.price !== previous.price || row.promoPrice !== previous.promoPrice || row.status !== previous.status
      || row.maxPromoPrice !== previous.maxPromoPrice || row.promoCrossedPrice !== previous.promoCrossedPrice ||
      row.crossedPrice !== previous.crossedPrice ||
      Object.keys(row.thresholds).some((name) => row.thresholds[name] !== previous.thresholds[name])) {
      return block('Цена, порог или участие изменились. Синхронизируйте товары и повторите расчёт')
    }
    if (action === 'remove') {
      return row.status === 'MANUAL' ? { ...result, ready: true, reason: 'Готов к исключению из акции' }
        : block('Товар не участвует вручную')
    }
    const best = row.economics.best
    if (!best) return block(row.economics.reason)
    if (best.promo !== row.price) return block('Для изменения цены требуется прогноз продаж')
    if (row.maxPromoPrice != null && best.promo > row.maxPromoPrice) return block('Превышен допустимый порог акции')
    if (row.status === 'MANUAL' && row.promoPrice === best.promo) return block('Товар уже участвует по этой цене')
    const crossed = row.promoCrossedPrice > 0 ? row.promoCrossedPrice : row.crossedPrice
    const ready = best.promo % 100 === 0 && crossed > 0 && crossed % 100 === 0 &&
      best.promo * 100 <= crossed * 95 && best.promo * 100 >= crossed
    return { ...result, price: best.promo, crossed, level: best.title, unit: best.unit, ready,
      reason: ready ? 'Готов к участию без снижения текущей цены' : 'Для запроса Маркета нужна существующая зачёркнутая цена и скидка от 5 до 99%' }
  })
}

module.exports = { previewActions }
