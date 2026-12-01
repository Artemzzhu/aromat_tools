const assert = require('node:assert/strict')
const { test } = require('node:test')
const { normalizeMarkingScan } = require('../marking-scan.js')

const serial = '010460000000000821AbC*12&Efg678'
const key = '91TEST'
const signature = '92' + Buffer.alloc(32, 127).toString('base64')
const separated = [serial, key, signature].join('\x1d')

test('normalizes both compact and separated 91/92 scans without changing the fields', () => {
  for (const raw of [
    serial + key + signature,
    serial + '\x1d' + key + signature,
    serial + key + '\x1d' + signature,
    '{FNC1}' + [serial, key, signature].join('{GS}'),
    separated
  ]) {
    assert.equal(normalizeMarkingScan(raw), separated)
  }
})

test('leaves backslash intact in an explicitly separated serial and does not infer a shifted boundary', () => {
  const withSlash = serial.replace('*', '\\*')
  const complete = [withSlash, key, signature].join('\x1d')
  assert.equal(normalizeMarkingScan(complete), complete)
  assert.equal(normalizeMarkingScan(withSlash + key + signature), null)
  assert.equal(normalizeMarkingScan(serial + key + signature.slice(0, -1)), null)
})

test('retains the compact 93 format', () => {
  assert.equal(normalizeMarkingScan(serial + '93aB7z'), serial + '\x1d93aB7z')
})
