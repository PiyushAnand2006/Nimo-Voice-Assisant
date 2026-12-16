/**
 * services/system/pointerGuard.js
 * OpenSky-style "you took control" takeover detection.
 *
 * When NIMO is mid-action (a workflow running, or a click/typing sequence in
 * flight) and the user grabs the mouse or nudges a gamepad, the pointer moves
 * on its own. OpenSky pauses the action in that case so NIMO doesn't fight the
 * user for the cursor.
 *
 * This module records the pointer position before an action and, before each
 * subsequent step, checks whether the cursor drifted beyond the user's chosen
 * tolerance. If it did, the remaining steps are paused.
 *
 * Tolerance levels (Settings → Preferences → Pointer tolerance):
 *   sensitive  — 5 px  (original Mac/Linux behaviour)
 *   standard   — 10 px (Windows default)
 *   controller — 16 px during an action; also tolerates slow drift up to
 *                25 px/sec with a hard stop beyond 64 px from the start
 *                (gamepad stick drift)
 *
 * The cursor is read through Electron's screen API when available; in headless
 * mode there is no pointer to guard, so the guard is a no-op.
 */

const preferences = require('../settings/preferencesStore')
const logger = require('../../utils/logger')

const TOLERANCE_PX = { sensitive: 5, standard: 10, controller: 16 }
const CONTROLLER_DRIFT_PX_PER_SEC = 25
const CONTROLLER_HARD_STOP_PX = 64

let screenRef // cached electron screen module (null = unavailable / headless)
let screenResolved = false

function getScreen() {
  if (screenResolved) return screenRef
  screenResolved = true
  try {
    // Lazy require: headless Node has no electron module.
    screenRef = require('electron').screen
  } catch {
    screenRef = null
  }
  return screenRef
}

function tolerancePx() {
  const level = preferences.get().pointerTolerance || 'standard'
  return TOLERANCE_PX[level] != null ? TOLERANCE_PX[level] : 10
}

function readCursor() {
  const screen = getScreen()
  if (!screen) return null
  try {
    const p = screen.getCursorScreenPoint()
    return { x: p.x, y: p.y }
  } catch {
    return null
  }
}

/**
 * Create a guard for a multi-step action sequence.
 *
 * Usage:
 *   const guard = pointerGuard.createGuard()
 *   for (const step of steps) {
 *     const check = guard.check()
 *     if (check.paused) { ...stop...; break }
 *     await runStep(step)
 *   }
 *
 * The first check() call (before any step) always passes and anchors the
 * starting pointer position.
 */
function createGuard() {
  const start = readCursor()
  const startTs = Date.now()
  let anchored = start !== null

  return {
    /**
     * @returns {{paused:boolean, reason?:string, moved?:{dx:number,dy:number}}}
     */
    check() {
      if (!anchored) {
        // No pointer available (headless) — never pause.
        return { paused: false }
      }
      const cur = readCursor()
      if (!cur) return { paused: false }

      const dx = cur.x - start.x
      const dy = cur.y - start.y
      const dist = Math.hypot(dx, dy)
      const level = preferences.get().pointerTolerance || 'standard'
      const tol = tolerancePx()

      if (level === 'controller') {
        // Hard stop: never let it wander more than 64 px from the anchor.
        if (dist > CONTROLLER_HARD_STOP_PX) {
          return { paused: true, reason: 'pointer-hard-stop', moved: { dx, dy } }
        }
        // Slow drift allowance: tolerate up to 25 px/sec of movement.
        const elapsedSec = Math.max(0.001, (Date.now() - startTs) / 1000)
        const driftAllowed = CONTROLLER_DRIFT_PX_PER_SEC * elapsedSec
        if (dist > Math.max(tol, driftAllowed)) {
          return { paused: true, reason: 'pointer-drift', moved: { dx, dy } }
        }
        return { paused: false }
      }

      if (dist > tol) {
        return { paused: true, reason: 'pointer-moved', moved: { dx, dy } }
      }
      return { paused: false }
    }
  }
}

/**
 * Convenience: run a sequence of async step functions, pausing between steps
 * if the user takes control of the pointer.
 *
 * @param {Array<() => Promise<any>>} steps
 * @returns {Promise<{completed:number, paused:boolean, reason?:string}>}
 */
async function runGuarded(steps) {
  const guard = createGuard()
  let completed = 0
  for (const step of steps) {
    const check = guard.check()
    if (check.paused) {
      logger.info(`pointerGuard: paused after ${completed} step(s) — ${check.reason}.`)
      return { completed, paused: true, reason: check.reason }
    }
    await step()
    completed += 1
  }
  return { completed, paused: false }
}

module.exports = { createGuard, runGuarded, tolerancePx, readCursor, TOLERANCE_PX }