/**
 * core/httpApi.js
 * Single source of truth for NIMO's localhost HTTP API. Both the headless
 * dev server (server.js) and the Electron main process serve these routes,
 * so the UI behaves identically in `npm run ui:dev` and inside the app.
 *
 * Routes:
 *   GET  /api/health
 *   POST /api/run-command   { transcript, personality?, sessionId? }  → legacy fast-path + agent fallback
 *   POST /api/agent         { text, sessionId?, personality? }        → full agent brain
 *   POST /api/agent/reset   { sessionId? }                            → clear conversation memory
 *   GET  /api/timers
 *   POST /api/timers/cancel { id }
 *   GET  /api/os/apps?filter=
 *   POST /api/os/search-files { name, folder? }
 *   POST /api/tts           { text, opts? }
 *   GET  /api/keys          → provider key presence + masked tails
 *   POST /api/keys          { provider: 'gemini'|'elevenlabs', key } → save
 */

const constants = require('../config/constants')
const logger = require('../utils/logger')
const { parseCommand } = require('./commandParser')
const { runAgent, applyApproval } = require('./agent')
const { transcribeAudio } = require('./aiClient')
const appFinder = require('../services/system/appFinder')
const fileSearch = require('../services/system/fileSearch')
const timerManager = require('../services/system/timerManager')
const elevenLabsTts = require('../services/tts/elevenLabsTts')
const runtimeSettings = require('./runtimeSettings')
const keystore = require('../config/keystore')
const preferences = require('../services/settings/preferencesStore')
const llm = require('./llm')

let mainWindowRef = null
let dispatchIntentRef = null
let onSettingsChangedRef = null

// In-process event log buffer (mirrors the UI dev server's buffer so the
// dashboard log panel works inside Electron too).
const logBuffer = []

function pushLog(text, type = 'CLIENT', category = 'info') {
  logBuffer.unshift({
    id: `log-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    timestamp: new Date().toLocaleTimeString([], { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' }),
    type,
    text,
    category
  })
  if (logBuffer.length > 200) logBuffer.pop()
}

/** Electron main injects these after boot; headless mode skips them. */
function setContext({ mainWindow, dispatchIntent, onSettingsChanged } = {}) {
  if (mainWindow !== undefined) mainWindowRef = mainWindow
  if (dispatchIntent !== undefined) dispatchIntentRef = dispatchIntent
  if (onSettingsChanged !== undefined) onSettingsChangedRef = onSettingsChanged
}

// ── Plumbing ──────────────────────────────────────────────────────────────

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type'
}

function parseBody(req) {
  return new Promise((resolve, reject) => {
    let data = ''
    req.on('data', (chunk) => { data += chunk })
    req.on('end', () => {
      try { resolve(data ? JSON.parse(data) : {}) } catch { reject(new Error('Invalid JSON')) }
    })
    req.on('error', reject)
  })
}

function sendJson(res, statusCode, data) {
  try {
    res.writeHead(statusCode, { 'Content-Type': 'application/json', ...CORS_HEADERS })
    res.end(JSON.stringify(data))
  } catch (err) {
    logger.debug(`sendJson failed: ${err.message}`)
  }
}

// ── Request handler ───────────────────────────────────────────────────────

async function handleApiRequest(req, res) {
  const url = new URL(req.url || '/', `http://localhost:${constants.HTTP_SERVER_PORT}`)
  const pathname = url.pathname

  if (req.method === 'OPTIONS') return sendJson(res, 204, '')

  // ---- Health ----
  if (req.method === 'GET' && pathname === '/api/health') {
    return sendJson(res, 200, { ok: true, service: 'nimo-backend', agent: true, ts: Date.now() })
  }

  // ---- Event log buffer (dashboard live log inside Electron) ----
  if (req.method === 'GET' && pathname === '/api/logs') {
    return sendJson(res, 200, { logs: logBuffer, timers: [] })
  }

  if (req.method === 'POST' && pathname === '/api/logs/add') {
    try {
      const body = await parseBody(req)
      if (body.text) pushLog(String(body.text), body.type || 'CLIENT', body.category || 'info')
      return sendJson(res, 200, { ok: true })
    } catch {
      return sendJson(res, 200, { ok: true })
    }
  }

  if (req.method === 'POST' && pathname === '/api/logs/clear') {
    logBuffer.length = 0
    pushLog('Event log cleared.', 'SYSTEM', 'info')
    return sendJson(res, 200, { ok: true })
  }

  // ---- Full agent brain ----
  if (req.method === 'POST' && pathname === '/api/agent') {
    try {
      const body = await parseBody(req)
      const { text, sessionId, personality } = body
      if (!text || !String(text).trim()) {
        return sendJson(res, 400, { ok: false, error: 'Text is empty' })
      }
      const result = await runAgent({
        text: String(text),
        sessionId: sessionId || 'default',
        personality: personality || 'friendly'
      })
      pushLog(`You: "${String(text).slice(0, 120)}"`, 'YOU', 'voice')
      result.steps?.forEach((s) => pushLog(`Tool: ${s.summary}`, s.ok ? 'TOOL' : 'TOOL!', s.ok ? 'action' : 'error'))
      if (result.speak) pushLog(`NIMO: "${result.speak.slice(0, 140)}"`, 'NIMO', 'ai')
      return sendJson(res, 200, { ok: true, ...result })
    } catch (err) {
      logger.error(`/api/agent error: ${err.message}`)
      return sendJson(res, 200, {
        ok: false,
        action: 'agent',
        speak: err.speak || 'I had trouble thinking that through. Maybe try again?',
        text: err.speak || 'I had trouble thinking that through.',
        state: 'error',
        needsClarification: false,
        steps: [],
        cards: []
      })
    }
  }

  if (req.method === 'POST' && pathname === '/api/agent/reset') {
    try {
      const body = await parseBody(req)
      resetSession(body.sessionId)
      return sendJson(res, 200, { ok: true })
    } catch {
      return sendJson(res, 200, { ok: true })
    }
  }

  // ---- Approval gate: resolve a pending write/type action ----
  if (req.method === 'POST' && pathname === '/api/agent/approve') {
    try {
      const body = await parseBody(req)
      const result = await applyApproval({
        sessionId: body.sessionId || 'default',
        pendingId: body.pendingId,
        approved: Boolean(body.approved)
      })
      pushLog(`${body.approved ? 'APPROVED' : 'DECLINED'}: ${result.speak?.slice(0, 100) || ''}`, 'APPROVAL', body.approved ? 'action' : 'info')
      if (result.steps) result.steps.forEach((s) => pushLog(`Tool: ${s.summary}`, s.ok ? 'TOOL' : 'TOOL!', s.ok ? 'action' : 'error'))
      return sendJson(res, 200, result)
    } catch (err) {
      logger.error(`/api/agent/approve error: ${err.message}`)
      return sendJson(res, 200, { ok: false, speak: 'The approval could not be processed.', steps: [] })
    }
  }

  // ---- Legacy one-shot command (fast local intents + agent fallback) ----
  if (req.method === 'POST' && pathname === '/api/run-command') {
    try {
      const body = await parseBody(req)
      const { transcript, personality, sessionId } = body
      logger.info(`[RUN-COMMAND] transcript="${transcript}"`)

      if (!transcript || !String(transcript).trim()) {
        return sendJson(res, 400, { ok: false, error: 'Transcript is empty' })
      }

      const parsed = parseCommand(String(transcript))
      if (!parsed) {
        return sendJson(res, 200, { ok: true, action: 'unknown', result: '', speak: "I didn't catch that.", state: 'confused' })
      }

      // ai_query now routes through the agent (tools + clarification).
      if (parsed.intent === 'ai_query') {
        const result = await runAgent({
          text: parsed.params.text || String(transcript),
          sessionId: sessionId || 'default',
          personality: personality || 'friendly'
        })
        return sendJson(res, 200, { ok: true, ...result })
      }

      // Fast-path intents dispatch through the Electron-aware handler when
      // available; headless mode still covers timers, volume, apps, etc.
      const envelope = dispatchIntentRef
        ? await dispatchIntentRef(parsed.intent, parsed.params, mainWindowRef)
        : await headlessDispatch(parsed.intent, parsed.params)

      return sendJson(res, 200, {
        ok: true,
        action: envelope.action || parsed.intent,
        result: envelope.result || '',
        speak: envelope.speak || '',
        state: envelope.state || 'idle',
        openUrl: envelope.openUrl || undefined,
        results: envelope.results || undefined,
        timer: envelope.timer || undefined,
        stop: envelope.stop || false
      })
    } catch (err) {
      logger.error(`/api/run-command error: ${err.message}`)
      return sendJson(res, 200, { ok: false, action: 'error', result: err.message, speak: 'Something went wrong on my end.', state: 'error' })
    }
  }

  // ---- Timers ----
  if (req.method === 'GET' && pathname === '/api/timers') {
    try {
      const timers = timerManager.listTimers().map((t) => ({
        id: t.id,
        label: t.label,
        minutes: t.minutes,
        remaining: Math.max(0, Math.round(t.remainingMs / 1000)),
        active: t.remainingMs > 0
      }))
      return sendJson(res, 200, { ok: true, timers })
    } catch (err) {
      return sendJson(res, 200, { ok: false, timers: [], error: err.message })
    }
  }

  if (req.method === 'POST' && pathname === '/api/timers/cancel') {
    try {
      const body = await parseBody(req)
      const ok = timerManager.cancelTimer(body.id)
      return sendJson(res, 200, { ok, cancelled: ok })
    } catch (err) {
      return sendJson(res, 200, { ok: false, error: err.message })
    }
  }

  // ---- Voice input: transcribe a mic recording via Gemini ----
  if (req.method === 'POST' && pathname === '/api/agent/transcribe') {
    try {
      const body = await parseBody(req)
      const text = await transcribeAudio(String(body.audio || ''))
      return sendJson(res, 200, { ok: true, text })
    } catch (err) {
      logger.error(`/api/agent/transcribe error: ${err.message}`)
      return sendJson(res, 200, { ok: false, text: '', error: err.message })
    }
  }

  // ---- Computer-control mode: 'ask' (default) or 'granted' ----
  if (req.method === 'GET' && pathname === '/api/agent/control-mode') {
    return sendJson(res, 200, { ok: true, mode: runtimeSettings.get('controlMode') })
  }

  if (req.method === 'POST' && pathname === '/api/agent/control-mode') {
    try {
      const body = await parseBody(req)
      const mode = body.mode === 'granted' ? 'granted' : 'ask'
      runtimeSettings.set('controlMode', mode)
      pushLog(`Computer control mode: ${mode}`, 'SETTINGS', 'info')
      return sendJson(res, 200, { ok: true, mode })
    } catch (err) {
      return sendJson(res, 200, { ok: false, error: err.message })
    }
  }

  // ---- API keys: configure providers at runtime (no .env editing) ----
  // GET returns only presence + a masked tail — never the key itself.
  if (req.method === 'GET' && pathname === '/api/keys') {
    try {
      const mask = (key) => (key ? `••••${String(key).slice(-4)}` : '')
      const [gemini, elevenlabs] = await Promise.all([keystore.getKey(), keystore.getElevenLabsKey()])
      return sendJson(res, 200, {
        ok: true,
        keys: {
          gemini: { configured: Boolean(gemini), masked: mask(gemini) },
          elevenlabs: { configured: Boolean(elevenlabs), masked: mask(elevenlabs) }
        }
      })
    } catch (err) {
      return sendJson(res, 200, { ok: false, error: err.message })
    }
  }

  if (req.method === 'POST' && pathname === '/api/keys') {
    try {
      const body = await parseBody(req)
      const provider = body.provider === 'elevenlabs' ? 'elevenlabs' : 'gemini'
      const key = String(body.key || '').trim()
      if (key.length < 8) return sendJson(res, 400, { ok: false, error: 'That key looks too short' })
      const saved = provider === 'elevenlabs'
        ? await keystore.saveElevenLabsKey(key)
        : await keystore.saveKey(key)
      // Both services read process.env lazily at call time, so this makes the
      // key live immediately; keystore init re-populates env from the
      // keychain on every boot.
      if (provider === 'elevenlabs') process.env.ELEVENLABS_API_KEY = key
      else process.env.GEMINI_API_KEY = key
      pushLog(`${provider === 'elevenlabs' ? 'ElevenLabs (voice)' : 'Gemini (text)'} API key updated.`, 'SETTINGS', 'info')
      return sendJson(res, 200, { ok: true, provider, persisted: saved })
    } catch (err) {
      logger.error(`/api/keys error: ${err.message}`)
      return sendJson(res, 200, { ok: false, error: err.message })
    }
  }

  // ---- OS layer: installed apps (names only) ----
  if (req.method === 'GET' && pathname === '/api/os/apps') {
    try {
      const filter = (url.searchParams.get('filter') || '').toLowerCase()
      const apps = appFinder.listInstalledApps()
      const filtered = filter ? apps.filter((a) => a.name.toLowerCase().includes(filter)) : apps
      return sendJson(res, 200, { ok: true, count: apps.length, apps: filtered.slice(0, 100).map((a) => ({ name: a.name, folder: a.folder })) })
    } catch (err) {
      return sendJson(res, 200, { ok: false, apps: [], error: err.message })
    }
  }

  // ---- OS layer: read-only file search ----
  if (req.method === 'POST' && pathname === '/api/os/search-files') {
    try {
      const body = await parseBody(req)
      const r = await fileSearch.searchFiles({ name: body.name, folder: body.folder })
      return sendJson(res, 200, { ok: r.ok, speak: r.speak, ...r.data })
    } catch (err) {
      return sendJson(res, 200, { ok: false, error: err.message, results: [] })
    }
  }

  // ---- ElevenLabs TTS passthrough ----
  if (req.method === 'POST' && pathname === '/api/tts') {
    try {
      const body = await parseBody(req)
      const { text, opts } = body
      if (!text || !String(text).trim()) return sendJson(res, 400, { ok: false, error: 'Text is empty' })
      // TTS engines spell all-caps "NIMO" letter-by-letter — "Nimo" speaks
      // as one word.
      const data = await elevenLabsTts.synthesize(String(text).replace(/\bNIMO\b/g, 'Nimo'), opts || {})
      return sendJson(res, 200, { ok: true, data })
    } catch (err) {
      logger.error(`/api/tts error: ${err.message}`)
      return sendJson(res, 500, { ok: false, error: err.message })
    }
  }

  // ---- Settings: connection provider, shortcuts, approval, preferences ----
  // GET returns the full preference set + the provider catalog + key presence.
  if (req.method === 'GET' && pathname === '/api/settings') {
    try {
      const settings = preferences.get()
      const mask = (key) => (key ? `••••${String(key).slice(-4)}` : '')
      const [gemini, elevenlabs, openai, openrouter, deepseek] = await Promise.all([
        keystore.getKey().catch(() => null),
        keystore.getElevenLabsKey().catch(() => null),
        keystore.getProviderKey('openai').catch(() => null),
        keystore.getProviderKey('openrouter').catch(() => null),
        keystore.getProviderKey('deepseek').catch(() => null)
      ])
      return sendJson(res, 200, {
        ok: true,
        settings,
        providers: llm.PROVIDERS,
        keys: {
          gemini: { configured: Boolean(gemini), masked: mask(gemini) },
          elevenlabs: { configured: Boolean(elevenlabs), masked: mask(elevenlabs) },
          openai: { configured: Boolean(openai), masked: mask(openai) },
          openrouter: { configured: Boolean(openrouter), masked: mask(openrouter) },
          deepseek: { configured: Boolean(deepseek), masked: mask(deepseek) }
        }
      })
    } catch (err) {
      return sendJson(res, 200, { ok: false, error: err.message })
    }
  }

  // POST updates settings. A nested `connection.apiKey` is stored in the OS
  // keychain (never in the settings file) and stripped from the response.
  if (req.method === 'POST' && pathname === '/api/settings') {
    try {
      const body = await parseBody(req)
      const patch = {}

      if (body.connection && typeof body.connection === 'object') {
        const conn = { ...body.connection }
        if (conn.apiKey && String(conn.apiKey).trim().length >= 8) {
          const provider = String(conn.provider || 'gemini')
          if (provider === 'gemini') await keystore.saveKey(String(conn.apiKey).trim())
          else if (provider === 'elevenlabs') await keystore.saveElevenLabsKey(String(conn.apiKey).trim())
          else await keystore.saveProviderKey(provider, String(conn.apiKey).trim())
          // Make the key live immediately for lazy env readers.
          if (provider === 'gemini') process.env.GEMINI_API_KEY = String(conn.apiKey).trim()
          else if (provider === 'elevenlabs') process.env.ELEVENLABS_API_KEY = String(conn.apiKey).trim()
          pushLog(`${provider} API key updated.`, 'SETTINGS', 'info')
        }
        delete conn.apiKey
        patch.connection = conn
      }
      for (const k of ['approval', 'pointerTolerance', 'language', 'startAtLogin']) {
        if (body[k] !== undefined) patch[k] = body[k]
      }
      if (body.shortcuts && typeof body.shortcuts === 'object') patch.shortcuts = body.shortcuts

      const updated = preferences.update(patch)
      if (onSettingsChangedRef) {
        try { onSettingsChangedRef(updated) } catch (err) { logger.warn(`onSettingsChanged failed: ${err.message}`) }
      }
      pushLog('Settings updated.', 'SETTINGS', 'info')
      return sendJson(res, 200, { ok: true, settings: updated })
    } catch (err) {
      logger.error(`/api/settings error: ${err.message}`)
      return sendJson(res, 200, { ok: false, error: err.message })
    }
  }

  // POST tests connectivity for a provider (Settings → Connection → Test).
  if (req.method === 'POST' && pathname === '/api/settings/test') {
    try {
      const body = await parseBody(req)
      const result = await llm.testConnection({
        provider: body.provider,
        model: body.model,
        baseUrl: body.baseUrl,
        apiKey: body.apiKey || undefined
      })
      return sendJson(res, 200, { ok: Boolean(result.ok), ...result })
    } catch (err) {
      return sendJson(res, 200, { ok: false, message: err.message })
    }
  }

  // GET lists model ids for the picker (Ollama / OpenRouter).
  if (req.method === 'GET' && pathname === '/api/settings/models') {
    try {
      const provider = url.searchParams.get('provider') || 'gemini'
      const models = await llm.listModels(provider)
      return sendJson(res, 200, { ok: true, provider, models })
    } catch (err) {
      return sendJson(res, 200, { ok: true, provider: url.searchParams.get('provider') || 'gemini', models: [] })
    }
  }

  // POST toggles start-at-login (Electron only; headless is a no-op).
  if (req.method === 'POST' && pathname === '/api/settings/login-item') {
    try {
      const body = await parseBody(req)
      const enabled = Boolean(body.enabled)
      if (onSettingsChangedRef) {
        try { onSettingsChangedRef({ startAtLogin: enabled }) } catch { /* headless */ }
      }
      return sendJson(res, 200, { ok: true, startAtLogin: enabled })
    } catch (err) {
      return sendJson(res, 200, { ok: false, error: err.message })
    }
  }

  return sendJson(res, 404, { ok: false, error: `No route ${req.method} ${pathname}` })
}

// Minimal dispatch for headless mode (no Electron): only pure-Node intents.
async function headlessDispatch(intent, params) {
  const volumeControl = require('../services/system/volumeControl')
  const { executeLocalIntent, isLocalIntent } = require('../services/web/localCommandExecutor')
  const response = require('./responseBuilder')

  // Handle OpenSky-style local commands. Wrap the executor's {ok, speak,
  // action, data} into the {action, result, speak, state} envelope the
  // /api/run-command handler (and the Electron dispatchIntent path) expects.
  if (isLocalIntent(intent)) {
    const r = await executeLocalIntent(intent, params)
    const envelope = response.build(r.action || intent, r.data || {}, r.speak || '', r.ok ? 'happy' : 'confused')
    if (r.needsApproval) {
      envelope.needsApproval = true
      envelope.pendingApproval = r.pendingApproval || null
    }
    return envelope
  }

  switch (intent) {
    case 'set_volume': return response.volume({ level: await volumeControl.setVolume(params.value ?? 50) }, 'set')
    case 'volume_up': return response.volume({ level: await volumeControl.volumeUp() }, 'up')
    case 'volume_down': return response.volume({ level: await volumeControl.volumeDown() }, 'down')
    case 'set_timer': return response.setTimer(timerManager.setTimer(params.minutes, params.label || 'Timer'))
    case 'stop': {
      timerManager.cancelAll()
      return response.stop()
    }
    case 'get_time': {
      const now = new Date()
      return response.getTime({
        time: now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        date: now.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })
      })
    }
    case 'get_date': return response.getDate({ date: new Date().toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }) })
    default:
      return response.build('unknown', { intent }, "I can't do that in headless mode — start the NIMO app.", 'confused')
  }
}

module.exports = { handleApiRequest, setContext, sendJson, parseBody }
