/**
 * services/settings/preferencesStore.js
 * Persistent user preferences (OpenSky-style): connection provider + model,
 * global shortcuts, approval level, start-at-login, pointer tolerance and
 * language. Stored as JSON in the user's home directory so it survives
 * restarts and works identically in Electron and headless mode.
 *
 * Secrets are NEVER stored here — provider API keys live in the OS keychain
 * (config/keystore.js). This file only holds non-secret preferences.
 */

const fs = require('fs')
const path = require('path')
const os = require('os')
const logger = require('../../utils/logger')

// Resolved lazily so tests can point it at a temp file via env var.
function settingsFile() {
  return process.env.NIMO_SETTINGS_FILE || path.join(os.homedir(), '.nimo-settings.json')
}

const DEFAULTS = {
  connection: {
    // gemini | openai | openrouter | deepseek | ollama | custom
    provider: 'gemini',
    model: '',        // empty = provider default
    baseUrl: '',      // required for 'custom' / OpenAI-compatible gateways
    shareControlNames: false
  },
  shortcuts: {
    commandBar: 'Control+Space',
    dashboard: 'Control+Alt+N'
  },
  // sensitive | clicks | never  (mirrors OpenSky action-approval levels)
  approval: 'sensitive',
  startAtLogin: false,
  // sensitive | standard | controller  (gamepad / pointer drift tolerance)
  pointerTolerance: 'standard',
  language: 'automatic'
}

let cache = null

function deepMerge(base, patch) {
  const out = Array.isArray(base) ? [...base] : { ...base }
  for (const [k, v] of Object.entries(patch || {})) {
    if (v && typeof v === 'object' && !Array.isArray(v) && base && typeof base[k] === 'object' && !Array.isArray(base[k])) {
      out[k] = deepMerge(base[k], v)
    } else if (v !== undefined) {
      out[k] = v
    }
  }
  return out
}

function load() {
  if (cache) return cache
  try {
    const file = settingsFile()
    if (fs.existsSync(file)) {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
      cache = deepMerge(DEFAULTS, parsed)
    } else {
      cache = JSON.parse(JSON.stringify(DEFAULTS))
    }
  } catch (err) {
    logger.warn(`preferencesStore: could not load settings (${err.message}); using defaults.`)
    cache = JSON.parse(JSON.stringify(DEFAULTS))
  }
  return cache
}

function persist() {
  try {
    const file = settingsFile()
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, JSON.stringify(cache, null, 2), 'utf8')
  } catch (err) {
    logger.warn(`preferencesStore: could not save settings (${err.message}).`)
  }
}

/** Read the full settings object (always a fresh deep copy of the cache). */
function get() {
  return JSON.parse(JSON.stringify(load()))
}

/**
 * Merge a partial patch into the settings and persist.
 * @param {object} patch — nested partial (e.g. { connection: { provider: 'ollama' } })
 * @returns {object} the updated settings
 */
function update(patch) {
  const current = load()
  cache = deepMerge(current, patch)
  persist()
  logger.info(`preferencesStore: updated ${Object.keys(patch || {}).join(', ') || '(nothing)'}.`)
  return get()
}

/** Test helper: drop the in-memory cache (does not touch disk). */
function _resetCache() {
  cache = null
}

module.exports = { get, update, DEFAULTS, _resetCache }