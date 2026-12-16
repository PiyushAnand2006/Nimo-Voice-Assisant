/**
 * test/workflowStore.test.js
 * Unit tests for saved workflows (temp file via env var).
 */
process.env.NIMO_WORKFLOWS_FILE = require('path').join(require('os').tmpdir(), `nimo-test-workflows-${Date.now()}.json`)

const { test, after } = require('node:test')
const assert = require('node:assert')
const fs = require('fs')
const workflowStore = require('../services/system/workflowStore')

after(() => { try { fs.unlinkSync(process.env.NIMO_WORKFLOWS_FILE) } catch { /* already gone */ } })

test('save, list, run (with input substitution), and delete a workflow', () => {
  const saved = workflowStore.saveWorkflow('find-text', ['find on page', 'type {{query}}'])
  assert.strictEqual(saved.ok, true)

  const list = workflowStore.listWorkflows()
  assert.strictEqual(list.workflows.length, 1)
  assert.strictEqual(list.workflows[0].name, 'find-text')

  const run = workflowStore.runWorkflow('find-text', 'ferry tickets')
  assert.strictEqual(run.ok, true)
  assert.deepStrictEqual(run.steps, ['find on page', 'type ferry tickets'])

  const del = workflowStore.deleteWorkflow('find-text')
  assert.strictEqual(del.ok, true)
  assert.strictEqual(workflowStore.listWorkflows().workflows.length, 0)
})

test('rejects invalid names and empty/oversized steps', () => {
  assert.strictEqual(workflowStore.saveWorkflow('bad name!', ['x']).ok, false)
  assert.strictEqual(workflowStore.saveWorkflow('good-name', []).ok, false) // empty
  const many = Array.from({ length: 9 }, (_, i) => `step ${i}`)
  assert.strictEqual(workflowStore.saveWorkflow('good-name', many).ok, false) // > MAX_STEPS
})

test('duplicate workflow name is rejected', () => {
  assert.strictEqual(workflowStore.saveWorkflow('dup', ['a']).ok, true)
  assert.strictEqual(workflowStore.saveWorkflow('dup', ['b']).ok, false)
})

test('runWorkflow on a missing workflow reports an error', () => {
  const r = workflowStore.runWorkflow('does-not-exist', 'x')
  assert.strictEqual(r.ok, false)
  assert.match(r.error, /No workflow named/)
})

test('runWorkflow without input leaves placeholders intact', () => {
  workflowStore.saveWorkflow('keep', ['type {{query}}'])
  const run = workflowStore.runWorkflow('keep')
  assert.deepStrictEqual(run.steps, ['type {{query}}'])
})