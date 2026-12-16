/**
 * core/approvalPolicy.js
 * Single source of truth for "does this action need the user's approval?".
 *
 * OpenSky models action approval as a user-selectable level:
 *   'sensitive' (default) — clicks, typing, recording and most shortcuts ask
 *   'clicks'              — only clicks ask; typing/shortcuts run
 *   'never'               — nothing asks
 *
 * NIMO additionally has a session computer-control mode ('ask' | 'granted').
 * When control mode is 'granted' the user has explicitly authorized input
 * automation for the session, so no approval is requested (OpenSky's
 * "Never ask" equivalent).
 *
 * Categories:
 *   SAFE     — opening apps, moving the pointer, scrolling, reading  (never gated)
 *   CLICK    — clicking / numbered selection
 *   TYPE     — typing text into the focused app
 *   SHORTCUT — keyboard combos
 *   RECORD   — screen recording
 */

const runtimeSettings = require('./runtimeSettings')
const preferences = require('../services/settings/preferencesStore')

const CATEGORIES = {
  SAFE: 'safe',
  CLICK: 'click',
  TYPE: 'type',
  SHORTCUT: 'shortcut',
  RECORD: 'record'
}

/**
 * @param {string} category one of CATEGORIES
 * @returns {boolean} true when the action must surface an approval card
 */
function approvalRequired(category) {
  // Session-level grant overrides everything (user said "just do it").
  if (runtimeSettings.get('controlMode') === 'granted') return false

  // SAFE actions never require approval at any level.
  if (category === CATEGORIES.SAFE) return false

  const level = preferences.get().approval || 'sensitive'
  if (level === 'never') return false
  if (level === 'clicks') return category === CATEGORIES.CLICK
  // 'sensitive' (default): everything that isn't SAFE asks.
  return true
}

module.exports = { approvalRequired, CATEGORIES }