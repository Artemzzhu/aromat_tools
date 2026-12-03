const fs = require('node:fs/promises')
const path = require('node:path')
const { randomUUID } = require('node:crypto')

function createMarketStore(directory, safeStorage) {
  function assertEncryption() {
    if (!safeStorage.isEncryptionAvailable() || safeStorage.getSelectedStorageBackend?.() === 'basic_text') {
      throw new Error('Безопасное хранилище токенов недоступно.')
    }
  }
  async function load(name, fallback) {
    try { return await fs.readFile(path.join(directory, name)) } catch (error) {
      if (error.code === 'ENOENT') return fallback
      throw new Error('Не удалось прочитать данные модуля Маркета.')
    }
  }
  async function save(name, value) {
    const file = path.join(directory, name)
    const temp = file + '.' + randomUUID() + '.tmp'
    try {
      await fs.mkdir(directory, { recursive: true })
      await fs.writeFile(temp, value, { mode: 0o600 })
      await fs.rename(temp, file)
    } catch {
      throw new Error('Не удалось сохранить данные модуля Маркета.')
    } finally {
      await fs.rm(temp, { force: true }).catch(() => {})
    }
  }
  function parse(value) {
    try { return JSON.parse(value) } catch { throw new Error('Локальные данные модуля Маркета повреждены.') }
  }
  return {
    accounts: async () => {
      const encrypted = await load('accounts.bin', null)
      if (!encrypted) return []
      assertEncryption()
      let decrypted
      try { decrypted = safeStorage.decryptString(encrypted) } catch {
        throw new Error('Не удалось открыть хранилище токенов Маркета.')
      }
      return parse(decrypted)
    },
    saveAccounts: (accounts) => {
      assertEncryption()
      return save('accounts.bin', safeStorage.encryptString(JSON.stringify(accounts)))
    },
    data: async () => {
      const raw = await load('data.json', null)
      return raw ? parse(raw) : {}
    },
    saveData: (data) => save('data.json', JSON.stringify(data))
  }
}

module.exports = { createMarketStore }
