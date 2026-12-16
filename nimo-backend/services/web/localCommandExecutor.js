/**
 * services/web/localCommandExecutor.js
 * Shared executor for OpenSky-style local commands.
 * Used by both the Electron dispatchIntent path and the headless HTTP API, so
 * a command behaves identically whether it arrived via voice intent, the agent,
 * or a direct POST /api/run-command.
 *
 * The intent parser (core/intentMap.js) names some intents differently from the
 * command kinds in localCommands.js (e.g. intent 'type_text_cmd' vs kind 'type').
 * INTENT_TO_KIND bridges the two so there is a single execution implementation.
 */

const { matchLocalCommand, executeLocalCommand } = require('./localCommands')
const logger = require('../../utils/logger')

// intent name (intentMap.js) → localCommands kind
const INTENT_TO_KIND = {
  scroll_to_top: 'scroll_to',
  scroll_to_bottom: 'scroll_to',
  previous_tab: 'prev_tab',
  go_back: 'back',
  go_forward: 'forward',
  type_text_cmd: 'type',
  press_keys_cmd: 'press_keys',
  label_cmd: 'label',
  record_cmd: 'record'
}

// Every intent that has a local implementation.
const LOCAL_INTENTS = new Set([
  // scroll
  'scroll_down', 'scroll_up', 'scroll_to_top', 'scroll_to_bottom',
  // tabs
  'new_tab', 'reopen_tab', 'next_tab', 'previous_tab', 'switch_tab', 'last_tab',
  // navigation
  'go_back', 'go_forward', 'address_bar', 'find_on_page',
  // zoom
  'zoom_in', 'zoom_out', 'reset_zoom',
  // text / keys / capture
  'type_text_cmd', 'press_keys_cmd', 'label_cmd', 'screenshot', 'record_cmd',
  // numbered navigation
  'show_numbers', 'hide_numbers', 'click_number',
  // workflows
  'save_workflow', 'list_workflows', 'delete_workflow', 'run_workflow',
  // folders / apps
  'open_folder'
])

/**
 * Execute a local command by intent name and params.
 * @param {string} intent - intent name (e.g. 'scroll_down', 'type_text_cmd')
 * @param {object} params - params from the command parser
 * @returns {Promise<{ok:boolean, speak:string, action:string, data:any, needsApproval?:boolean}>}
 */
async function executeLocalIntent(intent, params) {
  const kind = INTENT_TO_KIND[intent] || intent
  const cmd = { kind, ...(params || {}) }

  // Normalize a few param-shape differences between the intent parser and the
  // localCommands parsers.
  if (intent === 'open_folder' && cmd.folder && !cmd.target) cmd.target = cmd.folder
  if ((intent === 'scroll_to_top' || intent === 'scroll_to_bottom') && !cmd.to) {
    cmd.to = intent === 'scroll_to_top' ? 'top' : 'bottom'
  }
  if (kind === 'type' && cmd.text === undefined && cmd.value !== undefined) cmd.text = cmd.value

  try {
    return await executeLocalCommand(cmd)
  } catch (err) {
    logger.warn(`localCommandExecutor: ${intent} failed: ${err.message}`)
    return {
      ok: false,
      speak: `I couldn't ${String(intent).replace(/_/g, ' ')}.`,
      action: intent,
      data: { error: err.message }
    }
  }
}

/**
 * Check if an intent is a local command (has a local implementation).
 * @param {string} intent
 * @returns {boolean}
 */
function isLocalIntent(intent) {
  return LOCAL_INTENTS.has(intent)
}

module.exports = { executeLocalIntent, isLocalIntent, INTENT_TO_KIND, LOCAL_INTENTS }