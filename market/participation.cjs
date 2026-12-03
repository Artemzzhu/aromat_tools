const batchSize = 100
const safeCode = (value) => typeof value === 'string' && /^[A-Z0-9_]{1,120}$/.test(value) ? value : undefined
const actionCodes = new Set(['upsert', 'remove'])

function unchangedPlan(previous, current) {
  const fresh = new Map(current.map((item) => [item.offerId, item]))
  return previous.filter(({ ready }) => ready).every((item) => {
    const row = fresh.get(item.offerId)
    return row?.ready && row.price === item.price && row.crossed === item.crossed && row.level === item.level && row.unit === item.unit
  })
}

async function applyParticipation(client, scope, promo, action, plan) {
  if (!actionCodes.has(action)) throw new Error('Неизвестное действие')
  const results = []
  for (let offset = 0; offset < plan.length; offset += batchSize) {
    const page = plan.slice(offset, offset + batchSize)
    const keys = page.map(({ offerId }) => offerId)
    let reply
    try {
      reply = action === 'remove'
        ? await client.deleteParticipation(scope.business, promo, keys)
        : await client.updateParticipation(scope.business, promo, page.map(({ offerId, price, crossed }) => ({
          offerId, params: { discountParams: { price: crossed / 100, promoPrice: price / 100 } }
        })))
    } catch {
      // A transport failure may happen after Market has processed the request.
      // Verify this batch and stop before sending further changes.
      results.push(...keys.map((offerId) => ({ offerId, transportError: true })))
      for (const { offerId } of plan.slice(offset + batchSize)) results.push({ offerId, skipped: true })
      break
    }
    const rejected = new Map((reply.rejectedOffers ?? []).map(({ offerId, reason }) => [offerId, safeCode(reason) ?? 'REJECTED']))
    const warning = new Map((reply.warningOffers ?? []).map(({ offerId, warnings }) => [offerId, Array.isArray(warnings) ? warnings.map(safeCode).filter(Boolean) : []]))
    for (const offerId of keys) results.push({ offerId, rejected: rejected.get(offerId), warnings: warning.get(offerId) })
  }
  let refreshed
  try {
    refreshed = new Map((await client.offers(scope.business, promo)).map((item) => [item.offerId, item]))
  } catch {
    // Successful HTTP responses are insufficient to mark individual changes as applied.
  }
  const wanted = new Map(plan.map((row) => [row.offerId, row]))
  return results.map((item) => {
    const state = refreshed?.get(item.offerId)
    const expected = wanted.get(item.offerId)
    const confirmed = action === 'remove' ? state?.status === 'NOT_PARTICIPATING'
      : state?.status === 'MANUAL' && state.params?.discountParams?.promoPrice * 100 === expected.price
    const status = item.skipped ? 'Пакет не отправлен' : item.rejected ? 'Маркет отклонил'
      : confirmed ? 'Подтверждено Маркетом' : 'Результат не подтверждён'
    return { ...item, name: expected.name, status }
  })
}

module.exports = { applyParticipation, unchangedPlan }
