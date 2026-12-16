/**
 * services/web/localCommands.js
 * OpenSky-style built-in local commands that run without asking a model:
 *   open browser / open files / open calculator / open downloads, etc.
 *   scroll down / scroll up 400 / scroll to the top
 *   new tab / next tab / previous tab / go back / go forward
 *   address bar / find on page / zoom in / zoom out / reset zoom
 *   type Hello / press primary+a
 *   label Look here / screenshot / record N
 *   show numbers / click N / hide numbers
 *   save workflow / run workflow / list workflows / delete workflow
 *
 * Sensitive actions (type / press keys / numbered click / record) pass through
 * core/approvalPolicy; when approval is required the result carries
 * { needsApproval, approvalTool, approvalArgs } so the agent layer can register
 * a resolvable pending action.
 *
 * Each command returns { ok, speak, action, data } so the IPC layer can forward
 * it to the renderer.
 */

const path = require('path')
const os = require('os')
const appLauncher = require('../system/appLauncher')
const fileOpener = require('../system/fileOpener')
const screenshotter = require('../system/screenshotter')
const numberedNavigation = require('../system/numberedNavigation')
const workflowStore = require('../system/workflowStore')
const pointerGuard = require('../system/pointerGuard')
const logger = require('../../utils/logger')
const { approvalRequired, CATEGORIES } = require('../../core/approvalPolicy')

// Known app names → spoken aliases. appLauncher already has a map; we add
// folder aliases and common desktop apps here.
const FOLDER_MAP = {
  downloads: 'Downloads',
  documents: 'Documents',
  desktop: 'Desktop',
  pictures: 'Pictures',
  videos: 'Videos',
  music: 'Music'
}

const APP_ALIASES = {
  browser: 'chrome',
  files: 'explorer',
  calculator: 'calculator',
  calendar: 'calendar',
  notes: 'notepad',
  edge: 'edge',
  word: 'word',
  excel: 'excel',
  vs_code: 'vscode',
  'vs code': 'vscode',
  whatsapp: 'whatsapp',
  teams: 'teams'
}

// Wheel sign convention: positive notches scroll the page DOWN (content moves
// up). computerControl.scrollWheel maps notches → dwData internally. If a real
// display shows the opposite direction, flip this constant.
const SCROLL_DOWN_NOTCH_SIGN = 1

/** Convert a pixel distance to a clamped wheel-notch count (1..30). */
function pixelsToNotches(pixels) {
  const n = Math.round(Math.abs(Number(pixels) || 0) / 120)
  return Math.max(1, Math.min(30, n || 1))
}

// Names of workflows currently executing. A workflow step that itself says
// "run workflow <name>" would otherwise recurse forever; this set makes a
// re-entrant run a no-op instead of a stack overflow.
const activeWorkflows = new Set()

// ── Parsers ───────────────────────────────────────────────────────────────

/** Parse "open <target>" into { kind: 'open_folder'|'open_app', target }. */
function parseOpenCommand(text) {
  const m = text.match(/^open\s+(?:up\s+)?(.+?)(?:\s+app)?\s*$/i)
  if (!m) return null
  const target = m[1].trim().toLowerCase()
  const folder = FOLDER_MAP[target]
  return { kind: folder ? 'open_folder' : 'open_app', target }
}

/** Parse "scroll down/up [N|a bit|a little]" → { kind:'scroll', direction, amount }. */
function parseScrollCommand(text) {
  const m = text.match(/^scroll\s+(down|up)(?:\s+(\d+|a\s+bit|a\s+little))?\s*$/i)
  if (!m) return null
  const raw = m[2]
  let amount
  if (!raw) amount = 600
  else if (/a\s+bit/i.test(raw) || /a\s+little/i.test(raw)) amount = 200
  else amount = Math.min(3000, Math.max(1, parseInt(raw, 10) || 600))
  return { kind: 'scroll', direction: m[1].toLowerCase(), amount }
}

/** Parse "scroll to the top/bottom" → { kind:'scroll_to', to }. */
function parseScrollToCommand(text) {
  if (/^scroll\s+to\s+the\s+top$/i.test(text)) return { kind: 'scroll_to', to: 'top' }
  if (/^scroll\s+to\s+the\s+bottom$/i.test(text)) return { kind: 'scroll_to', to: 'bottom' }
  return null
}

function parseTabCommand(text) {
  if (/^new\s+tab$/i.test(text) || /^open\s+a\s+new\s+tab$/i.test(text)) return { kind: 'new_tab' }
  if (/^reopen\s+closed\s+tab$/i.test(text)) return { kind: 'reopen_tab' }
  const m = text.match(/^(next|previous)\s+tab$/i)
  if (m) return { kind: m[1].toLowerCase() === 'next' ? 'next_tab' : 'prev_tab' }
  const m2 = text.match(/^switch\s+to\s+tab\s+(\d+)$/i)
  if (m2) return { kind: 'switch_tab', tab: Math.min(9, Math.max(1, parseInt(m2[1], 10))) }
  if (/^last\s+tab$/i.test(text)) return { kind: 'last_tab' }
  return null
}

function parseNavCommand(text) {
  if (/^go\s+back$/i.test(text)) return { kind: 'back' }
  if (/^go\s+forward$/i.test(text)) return { kind: 'forward' }
  if (/^address\s+bar$/i.test(text)) return { kind: 'address_bar' }
  if (/^find\s+on\s+page$/i.test(text)) return { kind: 'find_on_page' }
  return null
}

function parseZoomCommand(text) {
  if (/^zoom\s+in$/i.test(text)) return { kind: 'zoom_in' }
  if (/^zoom\s+out$/i.test(text)) return { kind: 'zoom_out' }
  if (/^reset\s+zoom$/i.test(text)) return { kind: 'reset_zoom' }
  return null
}

function parseTextCommand(text) {
  const m = text.match(/^type\s+(.+)$/i)
  if (m) return { kind: 'type', text: m[1] }
  return null
}

function parsePressCommand(text) {
  const m = text.match(/^press\s+(.+)$/i)
  if (m) return { kind: 'press_keys', keys: m[1] }
  return null
}

function parseLabelCommand(text) {
  const m = text.match(/^label\s+(.+)$/i)
  if (m) return { kind: 'label', text: m[1] }
  return null
}

function parseScreenshotCommand(text) {
  if (/^(take\s+)?a?\s*screenshot$/i.test(text) || /^capture\s+screen$/i.test(text)) return { kind: 'screenshot' }
  return null
}

function parseRecordCommand(text) {
  const m = text.match(/^record\s+(\d+)$/i)
  if (m) return { kind: 'record', seconds: Math.min(15, Math.max(1, parseInt(m[1], 10))) }
  return null
}

function parseNumbersCommand(text) {
  if (/^show\s+numbers$/i.test(text)) return { kind: 'show_numbers' }
  if (/^hide\s+numbers$/i.test(text)) return { kind: 'hide_numbers' }
  const m = text.match(/^click\s+(\d+)$/i)
  if (m) return { kind: 'click_number', number: parseInt(m[1], 10) }
  return null
}

function parseWorkflowCommand(text) {
  const m = text.match(/^save\s+workflow\s+(\S+)\s+(\[.*\])\s*$/i)
  if (m) {
    let steps
    try { steps = JSON.parse(m[2]) } catch { return { ok: false, error: 'Steps must be a JSON array of commands.' } }
    return { kind: 'save_workflow', name: m[1], steps }
  }
  if (/^list\s+workflows$/i.test(text)) return { kind: 'list_workflows' }
  const m2 = text.match(/^delete\s+workflow\s+(\S+)\s*$/i)
  if (m2) return { kind: 'delete_workflow', name: m2[1] }
  const m3 = text.match(/^run\s+workflow\s+(\S+)(?:\s+with\s+(.+))?\s*$/i)
  if (m3) return { kind: 'run_workflow', name: m3[1], input: m3[2] }
  return null
}

/**
 * Try to match the given text to a built-in local command.
 * @returns {object|null} { kind, ... } or null when no built-in matches.
 */
function matchLocalCommand(text) {
  const t = String(text || '').trim()
  if (!t) return null

  const parsers = [
    parseWorkflowCommand,   // most specific first (multi-word)
    parseNumbersCommand,
    parseScrollToCommand,
    parseScrollCommand,
    parseTabCommand,
    parseNavCommand,
    parseZoomCommand,
    parseRecordCommand,
    parseTextCommand,
    parsePressCommand,
    parseLabelCommand,
    parseScreenshotCommand,
    parseOpenCommand        // broadest ("open X") last
  ]

  for (const parse of parsers) {
    const result = parse(t)
    if (result) return result
  }
  return null
}

// ── Execution helpers ─────────────────────────────────────────────────────

function control() {
  return require('../system/computerControl')
}

/** Run a single scroll given a direction and pixel amount. */
async function doScroll(direction, pixels) {
  const sign = direction === 'up' ? -SCROLL_DOWN_NOTCH_SIGN : SCROLL_DOWN_NOTCH_SIGN
  const notches = sign * pixelsToNotches(pixels)
  const r = await control().scrollWheel(notches)
  return r
}

// ── Executor ──────────────────────────────────────────────────────────────

/**
 * Execute a matched local command.
 * @param {object} cmd - result of matchLocalCommand() (or an intent-normalized cmd)
 * @returns {Promise<{ok:boolean, speak:string, action:string, data:any, needsApproval?:boolean, approvalTool?:string, approvalArgs?:object}>}
 */
async function executeLocalCommand(cmd) {
  switch (cmd.kind) {
    case 'open_folder': {
      // Open the actual folder in the file manager (NOT a web search — that is
      // what appLauncher would do for an unknown name).
      const target = String(cmd.target || '').toLowerCase()
      const folderName = FOLDER_MAP[target] || target
      const folderPath = path.join(os.homedir(), folderName)
      try {
        const r = await fileOpener.openFileOrFolder(folderPath)
        return {
          ok: Boolean(r.success),
          speak: r.success ? `Opening ${folderName}.` : `I couldn't open ${folderName}.`,
          action: 'open_folder',
          data: r
        }
      } catch (err) {
        return { ok: false, speak: `I couldn't open ${folderName}.`, action: 'open_folder', data: { error: err.message } }
      }
    }

    case 'open_app': {
      const target = cmd.target
      const app = APP_ALIASES[target] || target
      const r = await appLauncher.openApp(app)
      return {
        ok: r.success,
        speak: r.success ? `Opening ${target}.` : `I couldn't find ${target} on this device.`,
        action: 'open_app',
        data: r
      }
    }

    case 'scroll': {
      const r = await doScroll(cmd.direction, cmd.amount || 600)
      return { ok: true, speak: `Scrolled ${cmd.direction}.`, action: cmd.direction === 'up' ? 'scroll_up' : 'scroll_down', data: r }
    }
    case 'scroll_down': {
      const r = await doScroll('down', cmd.amount || 600)
      return { ok: true, speak: 'Scrolled down.', action: 'scroll_down', data: r }
    }
    case 'scroll_up': {
      const r = await doScroll('up', cmd.amount || 600)
      return { ok: true, speak: 'Scrolled up.', action: 'scroll_up', data: r }
    }
    case 'scroll_to': {
      const pixels = cmd.to === 'top' ? 3000 : 3000
      const direction = cmd.to === 'top' ? 'up' : 'down'
      const r = await doScroll(direction, pixels)
      return { ok: true, speak: `Scrolled to the ${cmd.to}.`, action: 'scroll_to', data: r }
    }

    case 'new_tab': {
      const r = await control().pressKeys('ctrl+t')
      return { ok: true, speak: 'Opened a new tab.', action: 'new_tab', data: r }
    }
    case 'reopen_tab': {
      const r = await control().pressKeys('ctrl+shift+t')
      return { ok: true, speak: 'Reopened the last closed tab.', action: 'reopen_tab', data: r }
    }
    case 'next_tab': {
      const r = await control().pressKeys('ctrl+tab')
      return { ok: true, speak: 'Next tab.', action: 'next_tab', data: r }
    }
    case 'prev_tab': {
      const r = await control().pressKeys('ctrl+shift+tab')
      return { ok: true, speak: 'Previous tab.', action: 'prev_tab', data: r }
    }
    case 'switch_tab': {
      const r = await control().pressKeys(`ctrl+${cmd.tab}`)
      return { ok: true, speak: `Switched to tab ${cmd.tab}.`, action: 'switch_tab', data: r }
    }
    case 'last_tab': {
      const r = await control().pressKeys('ctrl+9')
      return { ok: true, speak: 'Last tab.', action: 'last_tab', data: r }
    }
    case 'back': {
      const r = await control().pressKeys('alt+left')
      return { ok: true, speak: 'Going back.', action: 'back', data: r }
    }
    case 'forward': {
      const r = await control().pressKeys('alt+right')
      return { ok: true, speak: 'Going forward.', action: 'forward', data: r }
    }
    case 'address_bar': {
      const r = await control().pressKeys('ctrl+l')
      return { ok: true, speak: 'Address bar.', action: 'address_bar', data: r }
    }
    case 'find_on_page': {
      const r = await control().pressKeys('ctrl+f')
      return { ok: true, speak: 'Find on page.', action: 'find_on_page', data: r }
    }
    case 'zoom_in': {
      const r = await control().pressKeys('ctrl+plus')
      return { ok: true, speak: 'Zoomed in.', action: 'zoom_in', data: r }
    }
    case 'zoom_out': {
      const r = await control().pressKeys('ctrl+minus')
      return { ok: true, speak: 'Zoomed out.', action: 'zoom_out', data: r }
    }
    case 'reset_zoom': {
      const r = await control().pressKeys('ctrl+0')
      return { ok: true, speak: 'Zoom reset.', action: 'reset_zoom', data: r }
    }

    case 'type': {
      if (approvalRequired(CATEGORIES.TYPE)) {
        return {
          ok: false,
          needsApproval: true,
          speak: `I can type "${cmd.text}" into the focused app — shall I go ahead?`,
          action: 'type',
          approvalTool: 'type_text',
          approvalArgs: { text: cmd.text },
          data: { text: cmd.text, preview: cmd.text }
        }
      }
      const keyTyper = require('../system/keyTyper')
      const r = await keyTyper.typeIntoFocusedApp(cmd.text)
      return { ok: true, speak: `Typed ${cmd.text}.`, action: 'type', data: r }
    }

    case 'press_keys': {
      if (approvalRequired(CATEGORIES.SHORTCUT)) {
        return {
          ok: false,
          needsApproval: true,
          speak: `I can press ${cmd.keys} — shall I go ahead?`,
          action: 'press_keys',
          approvalTool: 'press_keys',
          approvalArgs: { keys: cmd.keys },
          data: { keys: cmd.keys }
        }
      }
      const r = await control().pressKeys(cmd.keys)
      return { ok: true, speak: `Pressed ${cmd.keys}.`, action: 'press_keys', data: r }
    }

    case 'label': {
      return { ok: true, speak: `Label: ${cmd.text}.`, action: 'label', data: { text: cmd.text } }
    }

    case 'screenshot': {
      const r = await screenshotter.takeScreenshot()
      return { ok: true, speak: `Screenshot saved as ${r.filename}.`, action: 'screenshot', data: r }
    }

    case 'record': {
      // Screen recording needs a renderer-side capture (desktopCapturer +
      // MediaRecorder writing a .webm). That is not wired up in this build, so
      // say so plainly instead of claiming a video was saved.
      return {
        ok: false,
        speak: "Screen recording isn't available in this build yet — I can't save a video right now.",
        action: 'record',
        data: { seconds: cmd.seconds, implemented: false }
      }
    }

    case 'show_numbers': {
      const r = await numberedNavigation.showNumbers()
      if (!r.ok) return { ok: false, speak: r.error || 'Could not show numbers.', action: 'show_numbers', data: r }
      return {
        ok: true,
        speak: `Showing ${r.controls.length} numbered controls. Say click and the number.`,
        action: 'show_numbers',
        data: r
      }
    }

    case 'hide_numbers': {
      const r = numberedNavigation.hideNumbers()
      return { ok: true, speak: 'Numbers hidden.', action: 'hide_numbers', data: r }
    }

    case 'click_number': {
      const entry = numberedNavigation.getNumber(cmd.number)
      if (!entry) {
        return { ok: false, speak: `No numbered control ${cmd.number}. Show numbers first.`, action: 'click_number', data: { error: 'no such number' } }
      }
      // A numbered click is a click → gated by the approval policy.
      if (approvalRequired(CATEGORIES.CLICK)) {
        return {
          ok: false,
          needsApproval: true,
          speak: `I found "${entry.name}" — shall I click it?`,
          action: 'click_number',
          approvalTool: 'click_mouse',
          approvalArgs: { x: entry.x, y: entry.y },
          data: { summary: `Click "${entry.name}" at (${entry.x}, ${entry.y})` }
        }
      }
      const r = await numberedNavigation.clickNumber(cmd.number)
      if (!r.ok) return { ok: false, speak: r.error || `Could not click number ${cmd.number}.`, action: 'click_number', data: r }
      return { ok: true, speak: `Clicked ${r.name}.`, action: 'click_number', data: r }
    }

    case 'save_workflow': {
      const r = workflowStore.saveWorkflow(cmd.name, cmd.steps)
      if (!r.ok) return { ok: false, speak: r.error, action: 'save_workflow', data: r }
      return { ok: true, speak: `Saved workflow ${cmd.name} with ${cmd.steps.length} steps.`, action: 'save_workflow', data: r }
    }

    case 'run_workflow': {
      // Re-entrancy guard: a workflow that (directly or transitively) runs
      // itself would otherwise recurse until the stack blows.
      const wfKey = String(cmd.name || '').toLowerCase()
      if (activeWorkflows.has(wfKey)) {
        return { ok: false, speak: `Workflow "${cmd.name}" is already running — I won't start it again.`, action: 'run_workflow', data: { reentrant: true } }
      }
      const r = workflowStore.runWorkflow(cmd.name, cmd.input)
      if (!r.ok) return { ok: false, speak: r.error, action: 'run_workflow', data: r }

      activeWorkflows.add(wfKey)
      try {
        // Execute each step sequentially, pausing if the user takes control of
        // the pointer mid-workflow (OpenSky "you took control" behaviour).
        const guard = pointerGuard.createGuard()
        let completed = 0
        for (const stepText of r.steps) {
          const check = guard.check()
          if (check.paused) {
            return {
              ok: false,
              speak: `Paused — you took control, so I stopped the workflow after ${completed} step${completed === 1 ? '' : 's'}.`,
              action: 'run_workflow',
              data: { ...r, completed, paused: true, reason: check.reason }
            }
          }
          const stepCmd = matchLocalCommand(stepText)
          if (stepCmd) {
            const stepResult = await executeLocalCommand(stepCmd)
            // A step that itself needs approval halts the workflow.
            if (stepResult.needsApproval) {
              return {
                ok: false,
                needsApproval: true,
                speak: stepResult.speak,
                action: 'run_workflow',
                approvalTool: stepResult.approvalTool,
                approvalArgs: stepResult.approvalArgs,
                data: { ...r, completed, pausedStep: stepText }
              }
            }
          }
          completed += 1
        }
        return {
          ok: true,
          speak: `Completed workflow ${cmd.name} — ${completed} step${completed === 1 ? '' : 's'} done.`,
          action: 'run_workflow',
          data: { ...r, completed }
        }
      } finally {
        activeWorkflows.delete(wfKey)
      }
    }

    case 'list_workflows': {
      const r = workflowStore.listWorkflows()
      const names = r.workflows.map((w) => w.name).join(', ') || 'none'
      return { ok: true, speak: `Saved workflows: ${names}.`, action: 'list_workflows', data: r }
    }

    case 'delete_workflow': {
      const r = workflowStore.deleteWorkflow(cmd.name)
      if (!r.ok) return { ok: false, speak: r.error, action: 'delete_workflow', data: r }
      return { ok: true, speak: `Deleted workflow ${cmd.name}.`, action: 'delete_workflow', data: r }
    }

    default:
      return { ok: false, error: `Unknown local command: ${cmd.kind}`, speak: `I don't know how to "${cmd.kind}" yet.`, action: 'unknown', data: {} }
  }
}

module.exports = {
  matchLocalCommand,
  executeLocalCommand,
  parseOpenCommand,
  parseScrollCommand,
  parseScrollToCommand,
  parseTabCommand,
  pixelsToNotches,
  SCROLL_DOWN_NOTCH_SIGN
}