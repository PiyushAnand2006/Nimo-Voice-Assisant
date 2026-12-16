/**
 * test/approvalPolicy.test.js
 * Unit tests for the unified action-approval policy.
 */
process.env.NIMO_SETTINGS_FILE = require('path').join(require('os').tmpdir(), `nimo-test-approval-${Date.now()}.json`)

const { test, after } = require('node:test')
const assert = require('node:assert')
const fs = require('fs')
const { approvalRequired, CATEGORIES } = require('../core/approvalPolicy')
const runtimeSettings = require('../core/runtimeSettings')
const preferences = require('../services/settings/preferencesStore')

after(() => { try { fs.unlinkSync(process.env.NIMO_SETTINGS_FILE) } catch { /* already gone */ } })

test('SAFE actions never require approval, at any level', () => {
  runtimeSettings.set('controlMode', 'ask')
  for (const level of ['sensitive', 'clicks', 'never']) {
    preferences.update({ approval: level })
    assert.strictEqual(approvalRequired(CATEGORIES.SAFE), false, `SAFE should be free at ${level}`)
  }
})

test('granted control mode disables approval for everything', () => {
  runtimeSettings.set('controlMode', 'granted')
  preferences.update({ approval: 'sensitive' })
  assert.strictEqual(approvalRequired(CATEGORIES.CLICK), false)
  assert.strictEqual(approvalRequired(CATEGORIES.TYPE), false)
  assert.strictEqual(approvalRequired(CATEGORIES.SHORTCUT), false)
  assert.strictEqual(approvalRequired(CATEGORIES.RECORD), false)
})

test('sensitive level asks for click / type / shortcut / record', () => {
  runtimeSettings.set('controlMode', 'ask')
  preferences.update({ approval: 'sensitive' })
  assert.strictEqual(approvalRequired(CATEGORIES.CLICK), true)
  assert.strictEqual(approvalRequired(CATEGORIES.TYPE), true)
  assert.strictEqual(approvalRequired(CATEGORIES.SHORTCUT), true)
  assert.strictEqual(approvalRequired(CATEGORIES.RECORD), true)
})

test('clicks level asks only for clicks', () => {
  preferences.update({ approval: 'clicks' })
  assert.strictEqual(approvalRequired(CATEGORIES.CLICK), true)
  assert.strictEqual(approvalRequired(CATEGORIES.TYPE), false)
  assert.strictEqual(approvalRequired(CATEGORIES.SHORTCUT), false)
  assert.strictEqual(approvalRequired(CATEGORIES.RECORD), false)
})

test('never level asks for nothing', () => {
  preferences.update({ approval: 'never' })
  assert.strictEqual(approvalRequired(CATEGORIES.CLICK), false)
  assert.strictEqual(approvalRequired(CATEGORIES.TYPE), false)
  assert.strictEqual(approvalRequired(CATEGORIES.SHORTCUT), false)
})