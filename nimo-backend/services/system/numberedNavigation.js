/**
 * services/system/numberedNavigation.js
 * Numbers the interactive controls in the active window so the user can say
 * "show numbers" then "click 2" (OpenSky-style numbered navigation).
 *
 * Primary path (Windows): enumerates REAL clickable controls from the focused
 * window's UI Automation tree via PowerShell (UIAutomationClient). Each control
 * gets its accessible Name, ControlType and on-screen centre in physical pixels.
 *
 * Fallback: if UI Automation returns nothing (some apps don't expose a tree),
 * we fall back to the Gemini vision model locating clickable elements in a
 * screenshot.
 *
 * Numbered badges live for NUMBER_DURATION_MS; a selection consumes its number.
 */

const { execFile } = require('child_process')
const logger = require('../../utils/logger')
const { NimoError } = require('../../utils/errorHandler')

const MAX_NUMBERS = 48
const NUMBER_DURATION_MS = 20000 // badges stay for 20 seconds

/** Active numbered overlay state: id → { id, x, y, name, role, expiresAt } */
const activeNumbers = new Map()

function runPs(script, timeoutMs = 15000) {
  const encoded = Buffer.from(script, 'utf16le').toString('base64')
  return new Promise((resolve, reject) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], { timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 }, (err, stdout) => {
      if (err) reject(new Error(String(stdout || err.message)))
      else resolve(String(stdout || '').trim())
    })
  })
}

// ── Windows UI Automation ─────────────────────────────────────────────────
// Walks the ControlView tree of the focused window and collects clickable
// controls (buttons, links, tabs, menu items, edits, checks, combos, lists).
// Coordinates are physical screen pixels (BoundingRectangle), which is exactly
// what SetCursorPos expects. NIMO's own windows are skipped.

const UIA_SCRIPT = `
$ErrorActionPreference = 'SilentlyContinue'
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes

$root = [System.Windows.Automation.AutomationElement]::RootElement
if (-not $root) { '[]'; exit }

$win = $root.CurrentFocusedElement
function Is-NimoWindow($el) {
  if (-not $el) { return $false }
  try {
    $n = $el.Current.Name
    if ($n -match '^(NIMO|Nimo)') { return $true }
  } catch {}
  return $false
}
if ((Is-NimoWindow $win) -or (-not $win)) {
  # Fall back to the first visible top-level window that isn't NIMO.
  $cond = [System.Windows.Automation.Condition]::TrueCondition
  foreach ($c in $root.FindAll([System.Windows.Automation.TreeScope]::Children, $cond)) {
    if (-not (Is-NimoWindow $c)) {
      try {
        if ($c.Current.IsOffscreen -eq $false -and $c.Current.Name) { $win = $c; break }
      } catch {}
    }
  }
}
if (-not $win) { '[]'; exit }

$clickable = 'Button|Hyperlink|TabItem|MenuItem|Edit|CheckBox|RadioButton|ComboBox|ListItem|SplitButton'
$walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
$results = New-Object System.Collections.ArrayList
$stack = New-Object System.Collections.Stack
$stack.Push($win)
$seen = 0

while ($stack.Count -gt 0 -and $results.Count -lt 48 -and $seen -lt 800) {
  $el = $stack.Pop()
  if (-not $el) { continue }
  $seen++
  try {
    $ct = $el.Current.ControlType.ProgrammaticName -replace 'ControlType\\.', ''
    if ($ct -match $clickable) {
      $r = $el.Current.BoundingRectangle
      if ($r.Width -ge 6 -and $r.Height -ge 6 -and $r.X -gt -200 -and $r.Y -gt -200) {
        $nm = $el.Current.Name
        if ([string]::IsNullOrWhiteSpace($nm)) { $nm = $ct }
        if ($nm.Length -gt 60) { $nm = $nm.Substring(0, 60) }
        [void]$results.Add([PSCustomObject]@{
          name = $nm
          role = $ct
          x = [int]($r.X + ($r.Width / 2))
          y = [int]($r.Y + ($r.Height / 2))
        })
      }
    }
    $child = $walker.GetFirstChild($el)
    while ($child -ne $null) {
      $stack.Push($child)
      $child = $walker.GetNextSibling($child)
    }
  } catch {}
}

if ($results.Count -eq 0) { '[]' } else { $results | ConvertTo-Json -Compress }
`

async function numberWindowsControlsUia() {
  const json = await runPs(UIA_SCRIPT)
  if (!json || json === '[]') return []
  // ConvertTo-Json emits a single object (not array) when there's one result.
  let parsed
  try { parsed = JSON.parse(json) } catch { return [] }
  const list = Array.isArray(parsed) ? parsed : [parsed]
  return list
    .filter((c) => c && Number.isFinite(c.x) && Number.isFinite(c.y))
    .slice(0, MAX_NUMBERS)
    .map((c, i) => ({ id: i + 1, x: Math.round(c.x), y: Math.round(c.y), name: c.name || `Control ${i + 1}`, role: c.role || 'unknown' }))
}

// ── Vision fallback ───────────────────────────────────────────────────────

async function numberWindowsControlsVision() {
  const screenVision = require('./screenVision')
  const { visionLocate } = require('../../core/aiClient')
  const { base64, width, height } = await screenVision.captureScreen()

  const prompt = `Look at this screenshot of the user's screen. Find up to ${MAX_NUMBERS} clickable UI elements (buttons, links, input fields, tabs, menu items).

Return ONLY a JSON array of objects, each with:
- "cx": center X as a fraction of the image width (0..1)
- "cy": center Y as a fraction of the image height (0..1)
- "name": brief label for the element (e.g. "Search button", "File menu")
- "role": element type (button, link, tab, input, menu, etc.)

Only include clearly clickable elements, sorted top-to-bottom then left-to-right. If none are found, return [].`

  const raw = await visionLocate(prompt, base64)
  const jsonText = (String(raw).match(/\[[\s\S]*\]/) || [])[0]
  if (!jsonText) return []

  const elements = JSON.parse(jsonText)
  const { screen } = require('electron')
  const { width: screenW, height: screenH } = screen.getPrimaryDisplay().bounds

  return elements
    .filter((el) => Number.isFinite(el.cx) && Number.isFinite(el.cy))
    .slice(0, MAX_NUMBERS)
    .map((el, i) => ({
      id: i + 1,
      x: Math.round(el.cx * screenW),
      y: Math.round(el.cy * screenH),
      name: el.name || `Control ${i + 1}`,
      role: el.role || 'unknown'
    }))
}

/** Detect clickable controls: real UI Automation first, vision as fallback. */
async function numberWindowsControls() {
  if (process.platform !== 'win32') {
    throw new NimoError('NUMBER_PLATFORM', 'Numbered navigation is only implemented on Windows.', 'Numbered navigation works on Windows.', 'error')
  }

  try {
    const uia = await numberWindowsControlsUia()
    if (uia.length) {
      logger.info(`numberedNavigation: UIA found ${uia.length} controls.`)
      return { controls: uia, source: 'uia' }
    }
    logger.info('numberedNavigation: UIA found nothing; falling back to vision.')
  } catch (err) {
    logger.warn(`numberedNavigation: UIA failed (${err.message}); falling back to vision.`)
  }

  const vision = await numberWindowsControlsVision()
  return { controls: vision, source: 'vision' }
}

// ── Public API ────────────────────────────────────────────────────────────

/** Assign numbers to the detected controls and register them temporarily. */
async function showNumbers() {
  const result = await numberWindowsControls()
  const now = Date.now()
  const numbered = result.controls.map((c) => {
    const id = c.id
    activeNumbers.set(id, {
      id,
      x: c.x,
      y: c.y,
      name: c.name,
      role: c.role,
      expiresAt: now + NUMBER_DURATION_MS
    })
    return { id, x: c.x, y: c.y, name: c.name, role: c.role }
  })
  logger.info(`numberedNavigation: showed ${numbered.length} numbered controls (via ${result.source}).`)
  return { ok: true, controls: numbered, durationMs: NUMBER_DURATION_MS, source: result.source }
}

/** Hide/clear all numbered badges. */
function hideNumbers() {
  const count = activeNumbers.size
  activeNumbers.clear()
  return { ok: true, cleared: count }
}

/** Fetch a still-valid numbered entry by its number (or null). */
function getNumber(number) {
  const entry = activeNumbers.get(number)
  if (!entry) return null
  if (Date.now() > entry.expiresAt) {
    activeNumbers.delete(number)
    return null
  }
  return entry
}

/** Click the control with the given number, if it's still valid. */
async function clickNumber(number) {
  const entry = getNumber(number)
  if (!entry) {
    return { ok: false, error: `No numbered control ${number}. Show numbers first.` }
  }

  const computerControl = require('./computerControl')
  try {
    await computerControl.moveCursor(entry.x, entry.y)
    await computerControl.clickMouse({ x: entry.x, y: entry.y })
    activeNumbers.delete(number)
    logger.info(`numberedNavigation: clicked number ${number} at (${entry.x}, ${entry.y}).`)
    return { ok: true, clicked: number, name: entry.name, x: entry.x, y: entry.y }
  } catch (err) {
    return { ok: false, error: err.message }
  }
}

/** List currently active numbers (for overlay rendering). */
function listNumbers() {
  const now = Date.now()
  const live = []
  for (const [id, entry] of activeNumbers) {
    if (now > entry.expiresAt) continue
    live.push({ id, x: entry.x, y: entry.y, name: entry.name, role: entry.role })
  }
  return { ok: true, numbers: live }
}

module.exports = { showNumbers, hideNumbers, getNumber, clickNumber, listNumbers, MAX_NUMBERS }