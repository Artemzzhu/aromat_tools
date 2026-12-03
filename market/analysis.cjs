const aliases = { тарлтон: 'tarlton', ингода: 'ingoda', саусеп: 'sausep', сундари: 'sundari',
  пекое: 'pekoe', броф: 'bopf', опа: 'opa', фбоп: 'fbop', чёрный: 'черный' }
const common = new Set(['чай', 'премиальный', 'подарочный', 'натуральный', 'вкусный', 'лучший', 'подарок'])
const weights = { brand: 20, grade: 25, size: 25, kind: 15, name: 15 }
const groups = {
  grade: /\b(pekoe|opa|op|fbop|bop|bopf)\b/u,
  type: /(?<![а-я])(черный|зеленый|белый|улун|пуэр|травяной)(?![а-я])/u,
  taste: /(?<![a-zа-я])(sausep|бергамот|мята|жасмин|манго|клубника|лимон|имбирь)(?![a-zа-я])/u,
  format: /(?<![а-я])(листовой|пакетированный|молотый|зерновой|растворимый)(?![а-я])/u
}
const normalize = (value) => String(value ?? '').toLocaleLowerCase('ru').replaceAll('ё', 'е')
  .replace(/[\p{L}]+/gu, (word) => aliases[word] ?? word)
const clean = (value) => normalize(value).replace(/[^\p{L}\p{N}]+/gu, ' ').trim()

function characteristics(product) {
  const details = (product.attributes ?? []).map(({ name, value, unit }) =>
    typeof name === 'string' && typeof value === 'string' ? name + ' ' + value + ' ' + (unit ?? '') : '').join(' ')
  const name = normalize([product.name, details].filter(Boolean).join(' '))
  const weight = /(?:^|[^\d.,])(\d+(?:[.,]\d+)?)\s*(килограмм[а-я]*|кг|kg|грамм[а-я]*|гр|г|g)(?![\p{L}])/u.exec(name)
  const pack = /(?:комплект|набор)\s*(?:из\s*)?(\d+)|\b(\d+)\s*[xх×]\s*\d|\b(\d+)\s*упаков/u.exec(name)
  const weightsInPack = /\d+(?:[.,]\d+)?\s*(?:кг|г|гр|грамм)\s*[xх×]\s*(\d+)(?!\d)/u.exec(name)
  const packets = /(\d+)\s*(?:пакетик|пакетов)/u.exec(name)
  return {
    brand: clean(product.brand) || /\b(tarlton|ingoda|sundari)\b/.exec(name)?.[1] || '',
    grams: weight ? Number(weight[1].replace(',', '.')) * (/^(к|k)/.test(weight[2]) ? 1000 : 1) : null,
    packs: pack || weightsInPack ? Number(pack?.[1] ?? pack?.[2] ?? pack?.[3] ?? weightsInPack[1])
      : /комплект|набор|[×]/.test(name) ? null : 1,
    packets: packets ? Number(packets[1]) : null,
    tea: /(?<![а-я])чай(?![а-я])/.test(name),
    ...Object.fromEntries(Object.entries(groups).map(([key, regex]) => [key, regex.exec(name)?.[1] ?? '']))
  }
}

function barcode(value) {
  if (typeof value !== 'string' || !/^(?:\d{8}|\d{12,14})$/.test(value) || /^0+$/.test(value)) return null
  const digits = [...value].map(Number)
  const check = digits.pop()
  const sum = digits.reverse().reduce((total, digit, index) => total + digit * (index % 2 ? 1 : 3), 0)
  return (10 - sum % 10) % 10 === check ? value.padStart(14, '0') : null
}

function distance(a, b) {
  let row = Array.from({ length: b.length + 1 }, (_, index) => index)
  for (let i = 0; i < a.length; i++) {
    const next = [i + 1]
    for (let j = 0; j < b.length; j++) next.push(Math.min(row[j + 1] + 1, next[j] + 1, row[j] + Number(a[i] !== b[j])))
    row = next
  }
  return row.at(-1)
}

function nameSimilarity(a, b) {
  const tokens = (name) => clean(name).slice(0, 256).split(' ').filter((word) => word && !common.has(word))
  const left = tokens(a)
  const right = tokens(b)
  if (!left.length || !right.length) return 0
  const ratio = (x, y) => 1 - distance(x, y) / Math.max(x.length, y.length, 1)
  const ordered = ratio(left.join(' '), right.join(' '))
  const sorted = ratio([...left].sort().join(' '), [...right].sort().join(' '))
  const both = [...new Set(left.filter((token) => right.includes(token)))].sort()
  const overlap = both.join(' ')
  const setText = (words) => [...both, ...new Set(words.filter((word) => !both.includes(word)))].join(' ')
  const set = Math.max(ratio(setText(left), setText(right)), ratio(overlap, setText(left)), ratio(overlap, setText(right)))
  return (ordered + sorted + set) / 3
}

const compatible = ['brand', 'grade', 'grams', 'packs', 'type', 'taste', 'format', 'packets']
const conflicts = (left, right) => compatible.filter((field) => left[field] && right[field] && left[field] !== right[field])

function matchProduct(market, ozon, link, rules = {}) {
  const left = characteristics(market)
  const codes = new Set((market.barcodes ?? []).map(barcode).filter(Boolean))
  const manualScore = rules.review ?? 80
  const autoScore = rules.auto ?? 95
  const linked = link ? ozon.find(({ id }) => id === link.ozonId) : null
  const confirmed = linked && signature(market) === link.marketSignature && signature(linked) === link.ozonSignature
    && !conflicts(left, linked.characteristics ?? characteristics(linked)).length
  const options = confirmed ? [linked] : ozon
  const candidates = options.flatMap((item) => {
    const right = item.characteristics ?? characteristics(item)
    const mismatches = conflicts(left, right)
    const identicalBarcode = (item.barcodes ?? []).some((value) => codes.has(barcode(value)))
    const identicalOffer = Boolean(market.offerId) && market.offerId === item.offerId
    const saved = link?.ozonId === item.id
    if (!saved && !identicalBarcode && !identicalOffer && mismatches.length) return []
    const fields = (keys) => keys.filter((key) => left[key] && left[key] === right[key]).length / keys.length
    const traitScore = weights.brand * fields(['brand']) + weights.grade * fields(['grade'])
      + weights.size * fields(['grams', 'packs']) + weights.kind * fields(['type', 'taste', 'format'])
    if (!saved && !identicalBarcode && !identicalOffer && Math.round(traitScore + weights.name) < manualScore) return []
    const similarity = Math.round(traitScore + weights.name * nameSimilarity(market.name, item.name))
    const score = identicalBarcode || identicalOffer ? Math.max(similarity, identicalBarcode ? 98 : 95) : similarity
    const method = saved ? 'Подтверждённая связь' : identicalBarcode ? 'Штрихкод' : identicalOffer ? 'Артикул' : 'Характеристики и название'
    const complete = ['brand', 'grams', 'packs', 'format'].every((key) => left[key] && right[key])
      && ['grade', 'type', 'taste', 'packets'].every((key) => left[key] === right[key])
      && (!(left.tea || right.tea) || Boolean(left.type && right.type && (left.grade || left.taste)))
      && (!/пакетирован/.test(left.format) || Boolean(left.packets && right.packets))
    if (saved || identicalBarcode || identicalOffer || score >= manualScore) {
      return [{ id: item.id, name: item.name, offerId: item.offerId, image: item.image,
        barcodes: item.barcodes, cost: item.cost, score, method, mismatches, complete, strong: identicalBarcode || identicalOffer }]
    }
    return []
  }).sort((a, b) => Number(b.id === link?.ozonId) - Number(a.id === link?.ozonId)
    || a.mismatches.length - b.mismatches.length || b.score - a.score)
  const first = candidates[0]
  if (link) {
    if (!linked || !first || first.id !== link.ozonId) return { status: 'Связанный товар недоступен', candidates }
    if (!confirmed) {
      return { status: 'Связь требует проверки', candidates }
    }
    return { status: link.automatic ? 'Сопоставлен автоматически' : 'Подтверждён вручную', product: linked, candidates }
  }
  if (!first) return { status: 'Товар не найден', candidates }
  if (first.mismatches.length) return { status: 'Обнаружено противоречие', candidates }
  const multiple = candidates.some((item) => item.id !== first.id && !item.mismatches.length &&
    (first.strong && item.strong || Math.abs(item.score - first.score) <= 3))
  if (multiple) return { status: 'Найдено несколько совпадений', candidates: candidates.slice(0, 5) }
  if (first.strong && first.complete && first.score >= autoScore) {
    return { status: 'Сопоставлен автоматически', product: ozon.find(({ id }) => id === first.id), candidates }
  }
  return { status: 'Требуется проверка', candidates: candidates.slice(0, 5) }
}

function indexMatches(products) {
  function indexBy(identify) {
    const index = new Map()
    for (const product of products) {
      for (const id of identify(product)) {
        if (!id) continue
        const indexed = index.get(id) ?? []
        indexed.push(product)
        index.set(id, indexed)
      }
    }
    return index
  }
  const byId = indexBy((item) => [item.id])
  const byOffer = indexBy((item) => [item.offerId])
  const byBarcode = indexBy((item) => (item.barcodes ?? []).map(barcode))
  const byGrade = indexBy((item) => [item.characteristics?.grade ?? characteristics(item).grade])
  return (item, link, rules) => {
    if ((rules?.review ?? 80) <= 100 - weights.grade) return products
    return [...new Set([...(byId.get(link?.ozonId) ?? []), ...(byOffer.get(item.offerId) ?? []),
      ...(byGrade.get(characteristics(item).grade) ?? []),
      ...(item.barcodes ?? []).flatMap((code) => byBarcode.get(barcode(code)) ?? [])])]
  }
}

function signature(item) {
  const { tea, ...traits } = characteristics(item)
  return JSON.stringify([traits, (item.barcodes ?? []).map(barcode).filter(Boolean).sort()])
}

function cents(value) {
  if (typeof value !== 'number' && typeof value !== 'string') return null
  const match = /^(\d{1,9})(?:[.,](\d{1,2}))?$/.exec(String(value).trim())
  if (!match) return null
  return Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'))
}

const levels = [['lightBestLevel', 'Лайт'], ['bestLevel', 'Бестселлер'], ['superBestLevel', 'Супер'],
  ['topBestLevel', 'Топ']]
const percent = (amount, basisPoints) => Number((BigInt(amount) * BigInt(basisPoints) + 5000n) / 10000n)
const ceilingDivide = (amount, denominator) => Number((BigInt(amount) + BigInt(denominator - 1)) / BigInt(denominator))

function economics(row, profile, limits) {
  const { price, cost, thresholds, stock } = row
  const known = Number.isSafeInteger(price) && price > 0 && Number.isSafeInteger(cost) && cost > 0
  const basis = profile?.rate
  const fixed = profile?.fixed
  const financial = known && Number.isSafeInteger(basis) && basis >= 0 && basis < 10000 && Number.isSafeInteger(fixed)
  const profit = (amount) => amount - cost - fixed - percent(amount, basis)
  const base = financial ? profit(price) : null
  const scenarios = levels.map(([key, title]) => {
    const threshold = thresholds[key]
    const promo = price > 0 && threshold > 0 ? Math.min(price, threshold, row.maxPromoPrice || Infinity) : null
    const unit = promo && financial ? profit(promo) : null
    const requiredGrowth = unit > 0 && base > 0 ? (base / unit - 1) * 100 : null
    const margin = unit === null ? null : unit / promo * 100
    const discount = promo ? (price - promo) / price * 100 : null
    const eligible = !row.stale && !profile?.excluded && unit > 0 && unit >= limits.unit && margin >= limits.margin && discount <= limits.discount
      && stock !== null && stock >= limits.stock
    return { key, title, threshold, promo, unit, requiredGrowth, discount, margin, eligible }
  })
  const best = scenarios.filter((item) => item.eligible).sort((a, b) => b.unit - a.unit)[0]
  const reason = row.stale ? 'Себестоимость устарела' : !known ? 'Нет цены или подтверждённой себестоимости'
    : !financial ? 'Укажите расходы товара' : stock === null ? 'Нет достоверного остатка'
      : !scenarios.some((item) => item.threshold) ? 'Маркет не вернул пороги уровней'
        : profile?.excluded ? 'Товар исключён' : !best ? 'Сценарии не проходят экономические ограничения'
          : best.promo === price ? 'Участие без снижения цены' : 'Требуется проверка прогноза продаж'
  const priceBasis = 10000 - basis
  const marginBasis = priceBasis - Math.round(limits.margin * 100)
  const breakEven = financial ? ceilingDivide((cost + fixed) * 10000, priceBasis) : null
  const floor = financial && marginBasis > 0
    ? Math.max(ceilingDivide((cost + fixed) * 10000, marginBasis),
      ceilingDivide((cost + fixed + limits.unit) * 10000, priceBasis)) : null
  return { scenarios, base, breakEven, floor, best: row.stale ? null : best ?? null, reason }
}

module.exports = { barcode, characteristics, matchProduct, indexMatches, signature, cents, economics, levels }
