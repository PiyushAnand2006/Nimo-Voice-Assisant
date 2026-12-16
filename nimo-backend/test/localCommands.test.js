/**
 * test/localCommands.test.js
 * Unit tests for the OpenSky-style local-command parsers (pure logic, no OS
 * actions are executed — only matchLocalCommand / pixelsToNotches).
 */
const { test } = require('node:test')
const assert = require('node:assert')
const { matchLocalCommand, pixelsToNotches } = require('../services/web/localCommands')

test('scroll commands parse direction + amount', () => {
  assert.deepStrictEqual(matchLocalCommand('scroll down'), { kind: 'scroll', direction: 'down', amount: 600 })
  assert.deepStrictEqual(matchLocalCommand('scroll up 400'), { kind: 'scroll', direction: 'up', amount: 400 })
  assert.deepStrictEqual(matchLocalCommand('scroll down a bit'), { kind: 'scroll', direction: 'down', amount: 200 })
  assert.deepStrictEqual(matchLocalCommand('scroll up a little'), { kind: 'scroll', direction: 'up', amount: 200 })
})

test('scroll-to-top / bottom', () => {
  assert.deepStrictEqual(matchLocalCommand('scroll to the top'), { kind: 'scroll_to', to: 'top' })
  assert.deepStrictEqual(matchLocalCommand('scroll to the bottom'), { kind: 'scroll_to', to: 'bottom' })
})

test('tab commands', () => {
  assert.deepStrictEqual(matchLocalCommand('new tab'), { kind: 'new_tab' })
  assert.deepStrictEqual(matchLocalCommand('open a new tab'), { kind: 'new_tab' })
  assert.deepStrictEqual(matchLocalCommand('next tab'), { kind: 'next_tab' })
  assert.deepStrictEqual(matchLocalCommand('previous tab'), { kind: 'prev_tab' })
  assert.deepStrictEqual(matchLocalCommand('switch to tab 3'), { kind: 'switch_tab', tab: 3 })
  assert.deepStrictEqual(matchLocalCommand('last tab'), { kind: 'last_tab' })
})

test('navigation + zoom commands', () => {
  assert.deepStrictEqual(matchLocalCommand('go back'), { kind: 'back' })
  assert.deepStrictEqual(matchLocalCommand('go forward'), { kind: 'forward' })
  assert.deepStrictEqual(matchLocalCommand('address bar'), { kind: 'address_bar' })
  assert.deepStrictEqual(matchLocalCommand('find on page'), { kind: 'find_on_page' })
  assert.deepStrictEqual(matchLocalCommand('zoom in'), { kind: 'zoom_in' })
  assert.deepStrictEqual(matchLocalCommand('reset zoom'), { kind: 'reset_zoom' })
})

test('open commands distinguish folder vs app', () => {
  assert.deepStrictEqual(matchLocalCommand('open downloads'), { kind: 'open_folder', target: 'downloads' })
  assert.deepStrictEqual(matchLocalCommand('open documents'), { kind: 'open_folder', target: 'documents' })
  assert.deepStrictEqual(matchLocalCommand('open chrome'), { kind: 'open_app', target: 'chrome' })
})

test('type / press / label / capture', () => {
  assert.deepStrictEqual(matchLocalCommand('type Hello world'), { kind: 'type', text: 'Hello world' })
  assert.deepStrictEqual(matchLocalCommand('press ctrl+f'), { kind: 'press_keys', keys: 'ctrl+f' })
  assert.deepStrictEqual(matchLocalCommand('label Look here'), { kind: 'label', text: 'Look here' })
  assert.deepStrictEqual(matchLocalCommand('screenshot'), { kind: 'screenshot' })
  assert.deepStrictEqual(matchLocalCommand('record 5'), { kind: 'record', seconds: 5 })
})

test('numbered navigation + workflows', () => {
  assert.deepStrictEqual(matchLocalCommand('show numbers'), { kind: 'show_numbers' })
  assert.deepStrictEqual(matchLocalCommand('hide numbers'), { kind: 'hide_numbers' })
  assert.deepStrictEqual(matchLocalCommand('click 2'), { kind: 'click_number', number: 2 })
  assert.strictEqual(matchLocalCommand('list workflows').kind, 'list_workflows')
  const saved = matchLocalCommand('save workflow find-text ["find on page","type {{query}}"]')
  assert.strictEqual(saved.kind, 'save_workflow')
  assert.strictEqual(saved.name, 'find-text')
  assert.deepStrictEqual(saved.steps, ['find on page', 'type {{query}}'])
})

test('free-form questions are NOT local commands', () => {
  assert.strictEqual(matchLocalCommand('what is the weather in Delhi'), null)
  assert.strictEqual(matchLocalCommand('tell me a joke'), null)
  assert.strictEqual(matchLocalCommand(''), null)
  assert.strictEqual(matchLocalCommand('   '), null)
})

test('pixelsToNotches converts and clamps', () => {
  assert.strictEqual(pixelsToNotches(120), 1)
  assert.strictEqual(pixelsToNotches(600), 5)
  assert.strictEqual(pixelsToNotches(3000), 25)
  assert.strictEqual(pixelsToNotches(100000), 30) // clamped to max
})