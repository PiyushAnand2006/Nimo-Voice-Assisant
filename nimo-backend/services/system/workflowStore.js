/**
 * services/system/workflowStore.js
 * Saved workflows: named sequences of local commands that can be replayed.
 *
 *   save workflow find-text ["find on page","type {{query}}"]
 *   run workflow find-text with ferry tickets
 *   list workflows
 *   delete workflow find-text
 *
 * Workflows are stored as plain JSON in the app data directory. Step templates
 * are stored without runtime inputs; inputs are supplied at run time.
 */

const fs = require('fs')
const path = require('path')
const os = require('os')
const logger = require('../../utils/logger')

const MAX_STEPS = 8
const MAX_NAME_LEN = 48

// Resolved lazily so tests can point it at a temp file via env var.
function workflowFile() {
  return process.env.NIMO_WORKFLOWS_FILE || path.join(os.homedir(), '.nimo-workflows.json')
}

let workflows = null // lazy load

function load() {
  if (workflows !== null) return workflows
  try {
    const file = workflowFile()
    if (fs.existsSync(file)) {
      workflows = JSON.parse(fs.readFileSync(file, 'utf8'))
      if (!Array.isArray(workflows)) workflows = []
    } else {
      workflows = []
    }
  } catch {
    workflows = []
  }
  return workflows
}

function save() {
  try {
    fs.writeFileSync(workflowFile(), JSON.stringify(workflows, null, 2), 'utf8')
  } catch (err) {
    logger.warn(`workflowStore: failed to persist: ${err.message}`)
  }
}

/** Test helper: drop the in-memory cache (does not touch disk). */
function _resetCache() {
  workflows = null
}

function findIndex(name) {
  return load().findIndex((w) => w.name.toLowerCase() === String(name).toLowerCase())
}

function validateName(name) {
  if (!name || typeof name !== 'string') return 'Workflow name is required.'
  const n = String(name).trim()
  if (!/^[A-Za-z0-9][A-Za-z0-9-]*$/.test(n)) {
    return 'Use up to 48 letters, numbers and hyphens, starting with a letter.'
  }
  if (n.length > MAX_NAME_LEN) return 'Workflow name is too long (max 48 characters).'
  return null
}

function validateSteps(steps) {
  if (!Array.isArray(steps) || steps.length === 0) return 'A workflow needs at least one step.'
  if (steps.length > MAX_STEPS) return `A workflow can have at most ${MAX_STEPS} steps.`
  for (const s of steps) {
    if (typeof s !== 'string' || !s.trim()) return 'Every step must be a non-empty command.'
  }
  return null
}

/** Save a new workflow (without running it). */
function saveWorkflow(name, steps) {
  const nameErr = validateName(name)
  if (nameErr) return { ok: false, error: nameErr }
  const stepErr = validateSteps(steps)
  if (stepErr) return { ok: false, error: stepErr }

  const idx = findIndex(name)
  if (idx >= 0) {
    return { ok: false, error: `A workflow named "${name}" already exists. Delete it first.` }
  }

  const entry = {
    name: String(name).trim(),
    steps: steps.map((s) => String(s).trim()),
    createdAt: Date.now()
  }
  load().push(entry)
  save()
  logger.info(`workflowStore: saved workflow "${name}" with ${steps.length} steps.`)
  return { ok: true, workflow: entry }
}

/** Run a saved workflow, substituting {{input}} placeholders with the given input.
 * Returns resolved steps for the caller to execute sequentially. */
function runWorkflow(name, input) {
  const wf = load().find((w) => w.name.toLowerCase() === String(name).toLowerCase())
  if (!wf) {
    return { ok: false, error: `No workflow named "${name}". Use "list workflows" to see saved ones.` }
  }

  const resolved = wf.steps.map((step) => {
    if (input === undefined || input === null) return step
    // Replace {{query}} and any {{...}} placeholder with the literal input.
    return step.replace(/\{\{[^}]*\}\}/g, String(input))
  })

  logger.info(`workflowStore: ran workflow "${name}" with ${resolved.length} steps.`)
  return { ok: true, name: wf.name, steps: resolved, input }
}

/** List all saved workflow names. */
function listWorkflows() {
  return { ok: true, workflows: load().map((w) => ({ name: w.name, steps: w.steps.length, createdAt: w.createdAt })) }
}

/** Delete a saved workflow by name. */
function deleteWorkflow(name) {
  const idx = findIndex(name)
  if (idx < 0) return { ok: false, error: `No workflow named "${name}".` }
  const removed = load().splice(idx, 1)[0]
  save()
  logger.info(`workflowStore: deleted workflow "${name}".`)
  return { ok: true, workflow: removed }
}

module.exports = { saveWorkflow, runWorkflow, listWorkflows, deleteWorkflow, MAX_STEPS, MAX_NAME_LEN, _resetCache }
