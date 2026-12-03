const fs = require('node:fs/promises')
const { randomUUID } = require('node:crypto')
const { pipeline } = require('node:stream/promises')
const { Transform, Readable } = require('node:stream')
const { createWriteStream } = require('node:fs')

const reportNames = Object.freeze({ orders: 'По заказам', services: 'По услугам Маркета' })
const maximumBytes = 150 * 1024 * 1024

function reportPeriod(from, to) {
  function asDay(input) {
    if (typeof input !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(input)) return NaN
    const timestamp = Date.parse(input)
    return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === input ? timestamp : NaN
  }
  const span = (asDay(to) - asDay(from)) / 86400000
  return span >= 0 && span < 365
}

function downloadUrl(input) {
  const url = new URL(input)
  if (url.protocol !== 'https:' || url.username || url.password || url.port ||
    !/(?:^|\.)(?:yandex\.ru|yandex\.net|yandexcloud\.net|yandex\.com)$/i.test(url.hostname)) {
    throw new Error('Неизвестный адрес файла отчёта.')
  }
  return url.href
}

async function downloadReport(input, target, fetch = globalThis.fetch) {
  const temporary = target + '.' + randomUUID() + '.tmp'
  try {
    const response = await fetch(downloadUrl(input), { redirect: 'error', signal: AbortSignal.timeout(60000) })
    if (!response.ok || !response.body || Number(response.headers.get('content-length')) > maximumBytes) throw new Error()
    let bytes = 0
    let prefix = Buffer.alloc(0)
    const guard = new Transform({
      transform(chunk, _encoding, done) {
        bytes += chunk.length
        if (bytes > maximumBytes) return done(new Error('Большой отчёт'))
        if (prefix.length < 4) {
          prefix = Buffer.concat([prefix, chunk.subarray(0, 4 - prefix.length)])
          if (prefix.length === 4 && prefix.readUInt32LE(0) !== 0x04034b50) return done(new Error('Файл не является XLSX'))
        }
        done(null, chunk)
      }
    })
    await pipeline(Readable.fromWeb(response.body), guard, createWriteStream(temporary, { flags: 'wx', mode: 0o600 }))
    if (bytes < 4) throw new Error()
    await fs.rename(temporary, target)
  } finally {
    await fs.rm(temporary, { force: true }).catch(() => {})
  }
}

module.exports = { reportNames, reportPeriod, downloadReport }
