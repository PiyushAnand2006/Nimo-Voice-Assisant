/**
 * test/preferencesStore.test.js
 * Unit tests for the persisted settings store (uses a temp file via env var).
 */
process.env.NIMO_SETTINGS_FILE = require('path').join(require('os').tmpdir(), `nimo-test-settings-${Date.now()}.json`)

const { test, after } = require('node:test')
const assert = require('node:assert')
const fs = require('fs')
const preferences = require('../services/settings/preferencesStore')

after(() => { try { fs.unlinkSync(process.env.NIMO_SETTINGS_FILE) } catch { /* already gone */ } })

test('returns defaults when no file exists', () => {
  const s = preferences.get()
  assert.strictEqual(s.connection.provider, 'gemini')
  assert.strictEqual(s.approval, 'sensitive')
  assert.strictEqual(s.pointerTolerance, 'standard')
  assert.strictEqual(s.startAtLogin, false)
  assert.strictEqual(s.shortcuts.commandBar, 'Control+Space')
  assert.strictEqual(s.shortcuts.dashboard, 'Control+Alt+N')
})

test('update merges nested connection settings and persists to disk', () => {
  preferences.update({ connection: { provider: 'ollama', model: 'qwen3-vl:2b-instruct' } })
  const s = preferences.get()
  assert.strictEqual(s.connection.provider, 'ollama')
  assert.strictEqual(s.connection.model, 'qwen3-vl:2b-instruct')
  assert.strictEqual(s.approval, 'sensitive') // unrelated default preserved

  const onDisk = JSON.parse(fs.readFileSync(process.env.NIMO_SETTINGS_FILE, 'utf8'))
  assert.strictEqual(onDisk.connection.provider, 'ollama')
})

test('update does not clobber unrelated fields', () => {
  preferences.update({ approval: 'clicks' })
  const s = preferences.get()
  assert.strictEqual(s.approval, 'clicks')
  assert.strictEqual(s.connection.provider, 'ollama') // still present
})

test('get returns a copy — mutating it does not affect the store', () => {
  const s = preferences.get()
  s.approval = 'never'
  assert.strictEqual(preferences.get().approval, 'clicks')
})