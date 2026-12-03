const day = 86400000
const formatDay = (timestamp) => new Date(timestamp).toISOString().slice(0, 10)
const marketToday = (now) => formatDay(now + 3 * 3600000)
const salesWindows = [7, 14, 30, 60, 90]

function orderPeriods(days, now = Date.now()) {
  const end = Date.parse(marketToday(now))
  const periods = []
  for (let from = end - days * day; from < end; from += 30 * day) {
    periods.push({ from: formatDay(from), to: formatDay(Math.min(end, from + 30 * day)) })
  }
  return periods
}

async function loadSales(client, scope, days, progress, now = Date.now()) {
  const periods = orderPeriods(days, now)
  const orders = new Map()
  for (const [index, period] of periods.entries()) {
    progress(index + 1, periods.length)
    const page = await client.orders(scope.business, scope.shop, period)
    for (const order of page) {
      if (String(order.campaignId) !== scope.shop || order.fake === true || order.orderId == null) continue
      const previous = orders.get(String(order.orderId))
      if (!previous || String(order.updateDate ?? '') >= String(previous.updateDate ?? '')) {
        orders.set(String(order.orderId), order)
      }
    }
  }
  const byOffer = new Map()
  const from = periods[0].from
  const to = periods.at(-1).to
  for (const order of orders.values()) {
    const date = order.creationDate?.slice(0, 10)
    if (!date || date < from || date >= to) continue
    for (const item of order.items ?? []) {
      if (typeof item.offerId !== 'string' || !Number.isSafeInteger(item.count) || item.count < 0) continue
      const observations = byOffer.get(item.offerId) ?? new Map()
      const current = observations.get(date) ?? { ordered: 0, delivered: 0, cancelled: 0, returned: 0, uncertain: 0 }
      current.ordered += item.count
      if (item.itemStatuses?.length) {
        const quantities = new Map()
        for (const { status, count } of item.itemStatuses) {
          if (Number.isSafeInteger(count) && count >= 0) quantities.set(status, (quantities.get(status) ?? 0) + count)
        }
        const total = [...quantities.values()].reduce((sum, count) => sum + count, 0)
        if (total <= item.count) {
          current.delivered += quantities.get('DELIVERED_TO_BUYER') ?? 0
          current.cancelled += quantities.get('CANCELLED') ?? 0
          current.returned += quantities.get('RETURNED') ?? 0
          current.uncertain += item.count - total
        } else {
          current.uncertain += item.count
        }
      } else if (order.status === 'DELIVERED') {
        current.delivered += item.count
      } else if (order.status === 'RETURNED') {
        current.returned += item.count
      } else if (order.status === 'CANCELLED') {
        current.cancelled += item.count
      } else if (order.status === 'PARTIALLY_RETURNED') {
        current.uncertain += item.count
      }
      observations.set(date, current)
      byOffer.set(item.offerId, observations)
    }
  }
  return { from, to, at: new Date(now).toISOString(),
    byOffer: Object.fromEntries([...byOffer].map(([offerId, observations]) => [offerId, [...observations.entries()].sort()])) }
}

function salesFor(sales, offerId, stock) {
  if (!sales) return null
  const end = Date.parse(sales.to)
  const observations = Object.hasOwn(sales.byOffer, offerId) ? sales.byOffer[offerId] : []
  const windows = Object.fromEntries(salesWindows.map((days) => {
    const cutoff = formatDay(end - days * day)
    if (cutoff < sales.from) return [days, null]
    const counts = { delivered: 0, returned: 0, ordered: 0, cancelled: 0, uncertain: 0 }
    for (const [date, amounts] of observations) {
      if (date < cutoff) continue
      for (const field of Object.keys(counts)) counts[field] += amounts[field]
    }
    return [days, counts]
  }))
  const month = windows[30]
  return { windows, stockDays: month?.delivered > 0 && stock !== null && !month.uncertain ? stock * 30 / month.delivered : null }
}

function estimateScenario(sales, stock, baseProfit, promoProfit, growth, horizon = 30) {
  const history = sales?.windows?.[30]
  if (!history?.delivered || history.uncertain || stock == null || baseProfit == null || promoProfit == null) return null
  const baseQuantity = Math.min(stock, Math.round(history.delivered * horizon / 30))
  const quantity = Math.min(stock, Math.max(0, Math.round(history.delivered * horizon / 30 * (1 + growth / 100))))
  const incremental = quantity * promoProfit - baseQuantity * baseProfit
  const required = promoProfit > 0 && baseProfit > 0 && baseQuantity > 0 ? Math.ceil(baseQuantity * baseProfit / promoProfit) : null
  return { quantity, baseQuantity, incremental, required, requiredGrowth: required == null ? null : (required / baseQuantity - 1) * 100 }
}

module.exports = { orderPeriods, loadSales, salesFor, estimateScenario }
