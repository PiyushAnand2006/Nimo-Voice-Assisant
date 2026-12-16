/**
 * core/llm.js
 * Provider-agnostic LLM adapter. NIMO's agent speaks ONE interface; this
 * module routes to the provider selected in Settings → Connection:
 *
 *   gemini      — Google Gemini via the official SDK (native function calling)
 *   openai      — OpenAI Chat Completions (gpt-4o, etc.)
 *   openrouter  — OpenRouter (any image+tool model)
 *   deepseek    — DeepSeek API
 *   ollama      — local Ollama (OpenAI-compatible endpoint, no key)
 *   custom      — any OpenAI-compatible gateway (base URL + optional key)
 *
 * The agent's conversation stays in Gemini "contents" format
 * ([{ role, parts: [{text}|{functionCall}|{functionResponse}] }]); this module
 * translates to/from OpenAI Chat Completions for the non-Gemini providers.
 *
 * API keys are read from the OS keychain (config/keystore.js) with env-var
 * fallbacks; nothing is ever logged.
 */

const { GoogleGenAI } = require('@google/genai')
const constants = require('../config/constants')
const logger = require('../utils/logger')
const { NimoError } = require('../utils/errorHandler')
const preferences = require('../services/settings/preferencesStore')
const keystore = require('../config/keystore')

// ── Provider catalog (mirrors OpenSky's connection list) ──────────────────

const PROVIDERS = [
  { id: 'gemini', name: 'Google Gemini', defaultModel: 'gemini-3.1-flash-lite', needsKey: true, voice: true, guide: 'https://aistudio.google.com/app/apikey', guideName: 'Google AI Studio' },
  { id: 'openai', name: 'OpenAI API', defaultModel: 'gpt-4o', needsKey: true, voice: false, baseUrl: 'https://api.openai.com/v1', guide: 'https://platform.openai.com/api-keys', guideName: 'OpenAI platform' },
  { id: 'openrouter', name: 'OpenRouter', defaultModel: 'google/gemini-4-neon', needsKey: true, voice: false, baseUrl: 'https://openrouter.ai/api/v1', guide: 'https://openrouter.ai/settings/keys', guideName: 'OpenRouter' },
  { id: 'deepseek', name: 'DeepSeek API', defaultModel: 'deepseek-chat', needsKey: true, voice: false, baseUrl: 'https://api.deepseek.com/v1', guide: 'https://platform.deepseek.com/api_keys', guideName: 'DeepSeek platform' },
  { id: 'ollama', name: 'Ollama (local)', defaultModel: 'qwen3-vl:2b-instruct', needsKey: false, voice: false, baseUrl: 'http://127.0.0.1:11434/v1', guide: 'https://ollama.com', guideName: 'Ollama' },
  { id: 'custom', name: 'OpenAI-compatible API', defaultModel: '', needsKey: false, voice: false, guide: '', guideName: '' }
]

// Env-var fallbacks (OpenSky supports these before launch).
const ENV_KEY = {
  openai: 'OPENAI_API_KEY',
  openrouter: 'OPENROUTER_API_KEY',
  deepseek: 'DEEPSEEK_API_KEY'
}

function providerById(id) {
  return PROVIDERS.find((p) => p.id === id) || PROVIDERS[0]
}

/** Resolve the API key for a provider: keychain first, then env var. */
async function resolveKey(providerId) {
  if (providerId === 'gemini') {
    try { const k = await keystore.getKey(); if (k) return k } catch { /* fall through */ }
    return process.env.GEMINI_API_KEY || ''
  }
  try {
    const k = await keystore.getProviderKey(providerId)
    if (k) return k
  } catch { /* fall through */ }
  const envName = ENV_KEY[providerId]
  return (envName && process.env[envName]) || ''
}

function resolveBaseUrl(providerId, conn) {
  const p = providerById(providerId)
  if (conn && conn.baseUrl && String(conn.baseUrl).trim()) return String(conn.baseUrl).trim().replace(/\/+$/, '')
  return (p.baseUrl || '').replace(/\/+$/, '')
}

function resolveModel(providerId, conn) {
  const p = providerById(providerId)
  const m = conn && conn.model && String(conn.model).trim()
  return m || p.defaultModel || constants.AI_MODEL
}

// ── Gemini → OpenAI message conversion ────────────────────────────────────

/**
 * Convert Gemini "contents" into OpenAI chat messages.
 *
 * Tool-call ids MUST match between the assistant message and its function
 * responses, or OpenAI rejects the request. Gemini expresses a call and its
 * response as separate parts with no shared id, so we correlate them
 * positionally: the assistant message that carries N tool_calls mints ids
 * call_0..call_N-1 and remembers them; the immediately following function
 * response parts reuse those same ids in order.
 */
function geminiToOpenAiMessages(contents) {
  const messages = []
  let idCounter = 0
  let lastCallIds = [] // ids minted by the most recent assistant tool_calls

  for (const c of contents || []) {
    const parts = c.parts || []
    if (c.role === 'user') {
      const textParts = parts.filter((p) => typeof p.text === 'string')
      const fnResponses = parts.filter((p) => p.functionResponse)
      if (textParts.length) {
        messages.push({ role: 'user', content: textParts.map((p) => p.text).join('\n') })
      }
      fnResponses.forEach((fr, i) => {
        messages.push({
          role: 'tool',
          tool_call_id: lastCallIds[i] || `call_${idCounter++}`,
          content: JSON.stringify(fr.functionResponse.response || {})
        })
      })
    } else if (c.role === 'model') {
      const fnCalls = parts.filter((p) => p.functionCall).map((p) => p.functionCall)
      const textParts = parts.filter((p) => typeof p.text === 'string')
      if (fnCalls.length) {
        lastCallIds = fnCalls.map(() => `call_${idCounter++}`)
        messages.push({
          role: 'assistant',
          content: textParts.map((p) => p.text).join('\n') || null,
          tool_calls: fnCalls.map((fc, i) => ({
            id: lastCallIds[i],
            type: 'function',
            function: { name: fc.name, arguments: JSON.stringify(fc.args || {}) }
          }))
        })
      } else if (textParts.length) {
        messages.push({ role: 'assistant', content: textParts.map((p) => p.text).join('\n') })
      }
    }
  }
  return messages
}

/** Convert Gemini function declarations to OpenAI tool schema. */
function geminiToolsToOpenAi(declarations) {
  return (declarations || []).map((t) => ({
    type: 'function',
    function: {
      name: t.name,
      description: t.description,
      parameters: convertSchema(t.parameters || { type: 'OBJECT', properties: {} })
    }
  }))
}

function convertSchema(s) {
  if (!s || !s.properties) return { type: 'object', properties: {} }
  const props = {}
  for (const [k, v] of Object.entries(s.properties)) {
    const type = String(v.type || 'STRING').toLowerCase()
    props[k] = { type: type === 'integer' ? 'integer' : type === 'number' ? 'number' : type === 'boolean' ? 'boolean' : type === 'array' ? 'array' : type === 'object' ? 'object' : 'string' }
    if (v.description) props[k].description = v.description
    if (Array.isArray(v.enum)) props[k].enum = v.enum
  }
  return { type: 'object', properties: props, required: Array.isArray(s.required) ? s.required : [] }
}

function safeJsonParse(s) {
  try { return JSON.parse(s) } catch { return {} }
}

// ── OpenAI-compatible generate ────────────────────────────────────────────

async function openAiCompatibleGenerate({ providerId, conn, systemInstruction, contents, tools, maxOutputTokens, temperature, timeoutMs = 90000 }) {
  const baseUrl = resolveBaseUrl(providerId, conn)
  if (!baseUrl) {
    throw new NimoError('NO_BASE_URL', `No base URL configured for provider "${providerId}".`, 'My connection is missing an address. Please check my settings.', 'error')
  }
  const apiKey = await resolveKey(providerId)
  const model = resolveModel(providerId, conn)

  const messages = []
  if (systemInstruction) messages.push({ role: 'system', content: systemInstruction })
  messages.push(...geminiToOpenAiMessages(contents))

  const body = {
    model,
    messages,
    max_tokens: maxOutputTokens || constants.AI_MAX_TOKENS,
    temperature: temperature ?? 0.7
  }
  const toolSpecs = geminiToolsToOpenAi(tools)
  if (toolSpecs.length) {
    body.tools = toolSpecs
    body.tool_choice = 'auto'
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  let res
  try {
    res = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {})
      },
      body: JSON.stringify(body),
      signal: controller.signal
    })
  } catch (err) {
    if (err.name === 'AbortError') {
      throw new NimoError('AI_TIMEOUT', `Request to ${providerId} timed out.`, 'My thoughts took too long — try again?', 'error')
    }
    throw new NimoError('AI_NETWORK', `Could not reach ${providerId}: ${err.message}`, 'I could not reach my brain service. Is it running?', 'error')
  } finally {
    clearTimeout(timer)
  }

  if (!res.ok) {
    const text = await res.text().catch(() => '')
    const hint = res.status === 401 || res.status === 403
      ? 'My API key for that provider looks wrong. Please check it in settings.'
      : `The ${providerId} service returned an error (${res.status}).`
    throw new NimoError(`AI_${res.status}`, `${providerId} HTTP ${res.status}: ${text.slice(0, 300)}`, hint, 'error')
  }

  const data = await res.json()
  const msg = data.choices?.[0]?.message || {}
  const text = typeof msg.content === 'string'
    ? msg.content
    : Array.isArray(msg.content)
      ? msg.content.map((c) => (typeof c === 'string' ? c : c.text || '')).join('')
      : ''

  const functionCalls = (msg.tool_calls || [])
    .filter((tc) => tc.function && tc.function.name)
    .map((tc) => ({ name: tc.function.name, args: safeJsonParse(tc.function.arguments) }))

  return {
    text: text.trim(),
    functionCalls,
    modelContent: null // non-Gemini: agent rebuilds the assistant turn from fnCalls
  }
}

// ── Gemini generate (native SDK) ──────────────────────────────────────────

// Cache one client per API key so we don't rebuild it on every turn (the key
// can change at runtime via Settings, so key on the key itself).
let geminiClient = null
let geminiClientKey = null

function getGeminiClient(apiKey) {
  if (!geminiClient || geminiClientKey !== apiKey) {
    geminiClient = new GoogleGenAI({ apiKey })
    geminiClientKey = apiKey
  }
  return geminiClient
}

async function geminiGenerate({ contents, systemInstruction, tools, maxOutputTokens, temperature }) {
  const apiKey = process.env.GEMINI_API_KEY || (await keystore.getKey().catch(() => null))
  if (!apiKey) {
    throw new NimoError('NO_API_KEY', 'Gemini API key not configured.', 'I do not have an API key set. Please add one in my settings.', 'error')
  }
  const ai = getGeminiClient(apiKey)
  const response = await ai.models.generateContent({
    model: constants.AI_MODEL,
    contents,
    config: {
      systemInstruction,
      maxOutputTokens: maxOutputTokens || constants.AI_MAX_TOKENS,
      temperature: temperature ?? 0.7,
      ...(tools && tools.length ? { tools: [{ functionDeclarations: tools }] } : {})
    }
  })
  return {
    text: (response.text || '').trim(),
    functionCalls: response.functionCalls || [],
    modelContent: response.candidates?.[0]?.content || null
  }
}

// ── Public API ────────────────────────────────────────────────────────────

/**
 * Generate a completion using the provider selected in Settings → Connection.
 * Returns { text, functionCalls, modelContent }.
 */
async function generate({ contents, systemInstruction, tools, maxOutputTokens, temperature }) {
  const conn = preferences.get().connection || {}
  const providerId = conn.provider || 'gemini'
  if (providerId === 'gemini') {
    return geminiGenerate({ contents, systemInstruction, tools, maxOutputTokens, temperature })
  }
  return openAiCompatibleGenerate({
    providerId, conn, systemInstruction, contents, tools, maxOutputTokens, temperature
  })
}

/**
 * Test connectivity for a provider (used by the Settings "Test" button).
 * @returns {Promise<{ok:boolean, message:string}>}
 */
async function testConnection({ provider, model, baseUrl, apiKey } = {}) {
  const providerId = provider || 'gemini'
  const conn = { ...(preferences.get().connection || {}), model: model || '', baseUrl: baseUrl || '' }
  try {
    if (providerId === 'gemini') {
      const key = apiKey || (await resolveKey('gemini'))
      if (!key) return { ok: false, message: 'No Gemini API key configured.' }
      const ai = new GoogleGenAI({ apiKey: key })
      const res = await ai.models.generateContent({
        model: conn.model || providerById('gemini').defaultModel,
        contents: [{ role: 'user', parts: [{ text: 'Reply with the single word: ok' }] }],
        config: { maxOutputTokens: 16, temperature: 0 }
      })
      return { ok: true, message: `Connected to Gemini (${res.text ? 'model responded' : 'empty reply'}).` }
    }

    if (providerId === 'ollama') {
      const base = resolveBaseUrl('ollama', conn)
      const tagsBase = base.replace(/\/v1\/?$/, '')
      const res = await fetch(`${tagsBase}/api/tags`)
      if (!res.ok) return { ok: false, message: `Ollama returned HTTP ${res.status}. Is it running?` }
      const data = await res.json()
      const names = (data.models || []).map((m) => m.name).slice(0, 5).join(', ')
      return { ok: true, message: names ? `Ollama reachable. Models: ${names}` : 'Ollama reachable (no models pulled yet).' }
    }

    // OpenAI-compatible: hit /models with the key.
    const base = resolveBaseUrl(providerId, conn)
    if (!base) return { ok: false, message: 'No base URL configured for this provider.' }
    const key = apiKey || (await resolveKey(providerId))
    const res = await fetch(`${base}/models`, {
      headers: key ? { Authorization: `Bearer ${key}` } : {}
    })
    if (!res.ok) {
      const hint = res.status === 401 || res.status === 403 ? 'API key rejected.' : `HTTP ${res.status}.`
      return { ok: false, message: `${providerById(providerId).name}: ${hint}` }
    }
    return { ok: true, message: `Connected to ${providerById(providerId).name}.` }
  } catch (err) {
    return { ok: false, message: `Could not connect: ${err.message}` }
  }
}

/**
 * List model ids for the picker. Ollama and OpenRouter support listing;
 * other providers return [] (the user types the model id).
 */
async function listModels(provider) {
  const providerId = provider || 'gemini'
  try {
    if (providerId === 'ollama') {
      const base = resolveBaseUrl('ollama', preferences.get().connection)
      const res = await fetch(`${base.replace(/\/v1\/?$/, '')}/api/tags`)
      if (!res.ok) return []
      const data = await res.json()
      return (data.models || []).map((m) => m.name).slice(0, 100)
    }
    if (providerId === 'openrouter') {
      const key = await resolveKey('openrouter')
      const res = await fetch('https://openrouter.ai/api/v1/models', {
        headers: key ? { Authorization: `Bearer ${key}` } : {}
      })
      if (!res.ok) return []
      const data = await res.json()
      return (data.data || []).map((m) => m.id).slice(0, 100)
    }
  } catch (err) {
    logger.debug(`llm.listModels(${providerId}) failed: ${err.message}`)
  }
  return []
}

module.exports = {
  PROVIDERS,
  generate,
  testConnection,
  listModels,
  resolveKey,
  resolveBaseUrl,
  resolveModel,
  providerById,
  // exported for unit tests
  geminiToOpenAiMessages,
  geminiToolsToOpenAi
}