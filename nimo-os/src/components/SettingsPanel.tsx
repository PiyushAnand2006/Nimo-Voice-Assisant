/**
 * components/SettingsPanel.tsx
 * OpenSky-style Settings → Connection + Preferences.
 *
 *   Connection  — pick the model provider (Gemini / OpenAI / OpenRouter /
 *                 DeepSeek / Ollama / any OpenAI-compatible gateway), choose the
 *                 model, paste a key (stored in the OS keychain), and Test it.
 *   Preferences — action-approval level, pointer/gamepad tolerance, start at
 *                 login, and the global shortcuts.
 *
 * Everything is read/written through the NIMO backend (/api/settings), so it
 * behaves identically in the Electron app and the browser dev server.
 */

import React, { useCallback, useEffect, useState } from 'react'
import {
  CheckCircle2, XCircle, Loader2, Eye, EyeOff, ExternalLink, KeyRound,
  Plug, Keyboard, Shield, Power, Cpu, Gamepad2, MousePointer2, Radio
} from 'lucide-react'
import type {
  NimoSettings, ProviderInfo, ProviderId, ApprovalLevel, PointerTolerance, KeyStatus
} from '../types'

const bridge = (window as unknown as { nimo?: unknown }).nimo
const isElectron = Boolean(bridge)
const API = isElectron ? 'http://localhost:3001' : ''

const APPROVAL_OPTIONS: Array<{ id: ApprovalLevel; label: string; blurb: string }> = [
  { id: 'sensitive', label: 'Ask for sensitive actions', blurb: 'Clicks, typing, recording and most shortcuts ask first. (Default)' },
  { id: 'clicks', label: 'Ask for clicks only', blurb: 'Only clicks ask; typing and shortcuts run.' },
  { id: 'never', label: 'Never ask', blurb: 'Everything runs immediately. Use with care.' }
]

const TOLERANCE_OPTIONS: Array<{ id: PointerTolerance; label: string; blurb: string }> = [
  { id: 'sensitive', label: 'Sensitive', blurb: '5 px — stops on the slightest movement.' },
  { id: 'standard', label: 'Standard', blurb: '10 px — the Windows default.' },
  { id: 'controller', label: 'Controller', blurb: '16 px + slow-drift allowance for gamepads.' }
]

export default function SettingsPanel() {
  const [settings, setSettings] = useState<NimoSettings | null>(null)
  const [providers, setProviders] = useState<ProviderInfo[]>([])
  const [keys, setKeys] = useState<Partial<Record<string, KeyStatus>>>({})
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [savedFlash, setSavedFlash] = useState(false)

  // Connection draft (edits are local until Save).
  const [provider, setProvider] = useState<ProviderId>('gemini')
  const [model, setModel] = useState('')
  const [baseUrl, setBaseUrl] = useState('')
  const [apiKey, setApiKey] = useState('')
  const [keyVisible, setKeyVisible] = useState(false)

  // Models for the picker (Ollama / OpenRouter list them).
  const [models, setModels] = useState<string[]>([])

  // Test-connection state.
  const [testing, setTesting] = useState(false)
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null)

  const fetchSettings = useCallback(async () => {
    try {
      const res = await fetch(`${API}/api/settings`)
      if (!res.ok) return
      const data = await res.json()
      if (!data?.ok) return
      setSettings(data.settings)
      setProviders(data.providers || [])
      setKeys(data.keys || {})
      const conn = data.settings?.connection
      if (conn) {
        setProvider(conn.provider || 'gemini')
        setModel(conn.model || '')
        setBaseUrl(conn.baseUrl || '')
      }
    } catch { /* offline */ } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { fetchSettings() }, [fetchSettings])

  // Load the model list when the provider supports it.
  useEffect(() => {
    let cancelled = false
    async function loadModels() {
      if (provider !== 'ollama' && provider !== 'openrouter') { setModels([]); return }
      try {
        const res = await fetch(`${API}/api/settings/models?provider=${provider}`)
        const data = await res.json()
        if (!cancelled) setModels(data?.models || [])
      } catch { if (!cancelled) setModels([]) }
    }
    loadModels()
    return () => { cancelled = true }
  }, [provider])

  const selectedProvider = providers.find((p) => p.id === provider)
  const keyStatus = keys[provider]
  // Base URL is required for custom gateways; shown for any non-Gemini provider
  // that has no built-in default. Gemini uses the SDK (no base URL concept).
  const showBaseUrl = provider === 'custom' || (provider !== 'gemini' && Boolean(selectedProvider) && !selectedProvider!.baseUrl)

  const saveConnection = async () => {
    setSaving(true)
    setTestResult(null)
    try {
      const body: Record<string, unknown> = {
        connection: { provider, model: model.trim(), baseUrl: baseUrl.trim() }
      }
      if (apiKey.trim().length >= 8) body.connection = { ...(body.connection as object), apiKey: apiKey.trim() }
      const res = await fetch(`${API}/api/settings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      })
      const data = await res.json()
      if (data?.ok) {
        setApiKey('')
        setSavedFlash(true)
        setTimeout(() => setSavedFlash(false), 2200)
        await fetchSettings()
      }
    } catch { /* offline */ } finally {
      setSaving(false)
    }
  }

  const testConnection = async () => {
    setTesting(true)
    setTestResult(null)
    try {
      const res = await fetch(`${API}/api/settings/test`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider, model: model.trim(), baseUrl: baseUrl.trim(), apiKey: apiKey.trim() || undefined })
      })
      const data = await res.json()
      setTestResult({ ok: Boolean(data?.ok), message: data?.message || (data?.ok ? 'Connected.' : 'Could not connect.') })
    } catch (err) {
      setTestResult({ ok: false, message: 'Could not reach the backend.' })
    } finally {
      setTesting(false)
    }
  }

  const patchSettings = async (patch: Record<string, unknown>) => {
    setSettings((s) => (s ? { ...s, ...(patch as Partial<NimoSettings>) } : s))
    try {
      await fetch(`${API}/api/settings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch)
      })
    } catch { /* offline */ }
  }

  if (loading) {
    return (
      <div className="flex h-full items-center justify-center text-white/40">
        <Loader2 className="h-5 w-5 animate-spin" />
      </div>
    )
  }
  if (!settings) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 text-center text-white/40">
        <XCircle className="h-6 w-6 opacity-50" />
        <p className="text-[11px] uppercase tracking-[0.18em]">Could not load settings — is the backend running?</p>
      </div>
    )
  }

  const sectionTitle = 'flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-[0.2em] text-white/45'

  return (
    <div className="space-y-5">
      {/* ═══ Connection ═══ */}
      <div className="rounded-2xl border border-white/10 bg-black/30 p-4">
        <p className={sectionTitle}><Plug className="h-3.5 w-3.5" /> Connection · which brain answers</p>
        <p className="mt-1.5 text-[11px] leading-relaxed text-white/40">
          NIMO runs on <span className="text-white/70">Google Gemini</span> by default, or any
          OpenAI-compatible model — including a <span className="text-white/70">local Ollama</span>. Keys live in your OS keychain.
        </p>

        {/* Provider grid */}
        <div className="mt-3 grid grid-cols-2 gap-2">
          {providers.map((p) => {
            const active = provider === p.id
            const configured = keys[p.id]?.configured
            return (
              <button
                key={p.id}
                onClick={() => { setProvider(p.id); setTestResult(null) }}
                className={`flex flex-col gap-1 rounded-xl border px-3 py-2.5 text-left transition-all ${
                  active ? 'border-[#6d7ef2]/60 bg-[#6d7ef2]/15' : 'border-white/10 bg-black/40 hover:border-white/25'
                }`}
              >
                <span className="flex items-center justify-between gap-1">
                  <span className="text-[12px] font-semibold text-white/90">{p.name}</span>
                  {p.needsKey && (configured
                    ? <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[#5eead4]" />
                    : <XCircle className="h-3.5 w-3.5 shrink-0 text-amber-400/70" />)}
                </span>
                <span className="text-[10px] text-white/40">{p.voice ? 'voice + text' : 'text'}{p.defaultModel ? ` · ${p.defaultModel}` : ''}</span>
              </button>
            )
          })}
        </div>

        {/* Model */}
        <div className="mt-3">
          <label className="text-[10px] uppercase tracking-[0.16em] text-white/40">Model</label>
          {models.length > 0 ? (
            <select
              value={model}
              onChange={(e) => setModel(e.target.value)}
              className="mt-1.5 w-full rounded-xl border border-white/10 bg-black/40 px-3 py-2 text-[12px] text-white outline-none focus:border-[#6d7ef2]/60"
            >
              <option value="">{selectedProvider?.defaultModel || 'provider default'}</option>
              {models.map((m) => <option key={m} value={m}>{m}</option>)}
            </select>
          ) : (
            <input
              value={model}
              onChange={(e) => setModel(e.target.value)}
              placeholder={selectedProvider?.defaultModel || 'model id'}
              list="nimo-models"
              className="mt-1.5 w-full rounded-xl border border-white/10 bg-black/40 px-3 py-2 text-[12px] text-white outline-none placeholder:text-white/25 focus:border-[#6d7ef2]/60"
            />
          )}
          <datalist id="nimo-models">{models.map((m) => <option key={m} value={m} />)}</datalist>
        </div>

        {/* Base URL (custom gateways) */}
        {showBaseUrl && (
          <div className="mt-3">
            <label className="text-[10px] uppercase tracking-[0.16em] text-white/40">Base URL</label>
            <input
              value={baseUrl}
              onChange={(e) => setBaseUrl(e.target.value)}
              placeholder="https://gateway.example.com/v1  or  http://127.0.0.1:8080/v1"
              className="mt-1.5 w-full rounded-xl border border-white/10 bg-black/40 px-3 py-2 text-[12px] text-white outline-none placeholder:text-white/25 focus:border-[#6d7ef2]/60"
            />
          </div>
        )}

        {/* API key — every provider except local Ollama may need one */}
        {provider !== 'ollama' && (
          <div className="mt-3">
            <label className="text-[10px] uppercase tracking-[0.16em] text-white/40">
              API key {keyStatus?.configured ? <span className="text-[#5eead4]">· saved {keyStatus.masked}</span> : ''}
            </label>
            <div className="mt-1.5 flex gap-2">
              <input
                type={keyVisible ? 'text' : 'password'}
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                placeholder={keyStatus?.configured ? 'replace key…' : 'paste your key…'}
                autoComplete="off"
                className="w-full rounded-xl border border-white/10 bg-black/40 px-3 py-2 text-[12px] text-white outline-none placeholder:text-white/25 focus:border-[#6d7ef2]/60"
              />
              <button onClick={() => setKeyVisible((v) => !v)} title={keyVisible ? 'Hide' : 'Show'} className="rounded-xl border border-white/10 px-2 text-white/40 transition-all hover:text-white">
                {keyVisible ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
            {selectedProvider?.guide && (
              <a href={selectedProvider.guide} target="_blank" rel="noopener noreferrer" className="mt-2 inline-flex items-center gap-1 text-[11px] text-[#a9b8ff] hover:underline">
                Get a key from the {selectedProvider.guideName} <ExternalLink className="h-3 w-3" />
              </a>
            )}
          </div>
        )}

        {/* Test + Save */}
        <div className="mt-4 flex items-center gap-2">
          <button
            onClick={testConnection}
            disabled={testing}
            className="flex items-center gap-1.5 rounded-xl border border-white/10 bg-black/40 px-3.5 py-2 text-[11px] font-bold uppercase tracking-wider text-white/70 transition-all hover:border-white/25 hover:text-white disabled:opacity-40"
          >
            {testing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Radio className="h-3.5 w-3.5" />} Test
          </button>
          <button
            onClick={saveConnection}
            disabled={saving}
            className="flex items-center gap-1.5 rounded-xl bg-[#6d7ef2]/25 px-4 py-2 text-[11px] font-bold uppercase tracking-wider text-[#a9b8ff] transition-all hover:bg-[#6d7ef2]/35 disabled:opacity-40"
          >
            {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : savedFlash ? <CheckCircle2 className="h-3.5 w-3.5 text-[#5eead4]" /> : <KeyRound className="h-3.5 w-3.5" />}
            {savedFlash ? 'Saved' : 'Save'}
          </button>
        </div>
        {testResult && (
          <p className={`mt-2.5 flex items-start gap-1.5 text-[11px] leading-relaxed ${testResult.ok ? 'text-[#5eead4]' : 'text-amber-300'}`}>
            {testResult.ok ? <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" /> : <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />}
            {testResult.message}
          </p>
        )}
      </div>

      {/* ═══ Action approval ═══ */}
      <div className="rounded-2xl border border-white/10 bg-black/30 p-4">
        <p className={sectionTitle}><Shield className="h-3.5 w-3.5" /> Action approval</p>
        <div className="mt-3 space-y-2">
          {APPROVAL_OPTIONS.map((opt) => (
            <button
              key={opt.id}
              onClick={() => patchSettings({ approval: opt.id })}
              className={`flex w-full items-start gap-3 rounded-xl border px-3.5 py-2.5 text-left transition-all ${
                settings.approval === opt.id ? 'border-[#6d7ef2]/60 bg-[#6d7ef2]/15' : 'border-white/10 bg-black/40 hover:border-white/25'
              }`}
            >
              <span className={`mt-0.5 h-3.5 w-3.5 shrink-0 rounded-full border-2 ${settings.approval === opt.id ? 'border-[#6d7ef2] bg-[#6d7ef2]' : 'border-white/30'}`} />
              <span>
                <span className="block text-[12px] font-semibold text-white/90">{opt.label}</span>
                <span className="block text-[10px] text-white/40">{opt.blurb}</span>
              </span>
            </button>
          ))}
        </div>
      </div>

      {/* ═══ Pointer / gamepad tolerance ═══ */}
      <div className="rounded-2xl border border-white/10 bg-black/30 p-4">
        <p className={sectionTitle}><Gamepad2 className="h-3.5 w-3.5" /> Pointer tolerance</p>
        <p className="mt-1.5 text-[11px] leading-relaxed text-white/40">
          How far the mouse may drift before NIMO pauses and hands control back to you — raise it if a gamepad stick drifts.
        </p>
        <div className="mt-3 grid grid-cols-3 gap-2">
          {TOLERANCE_OPTIONS.map((opt) => (
            <button
              key={opt.id}
              onClick={() => patchSettings({ pointerTolerance: opt.id })}
              title={opt.blurb}
              className={`flex flex-col items-center gap-1 rounded-xl border px-2 py-2.5 transition-all ${
                settings.pointerTolerance === opt.id ? 'border-[#6d7ef2]/60 bg-[#6d7ef2]/15' : 'border-white/10 bg-black/40 hover:border-white/25'
              }`}
            >
              <MousePointer2 className="h-4 w-4 text-white/70" />
              <span className="text-[11px] font-semibold text-white/85">{opt.label}</span>
            </button>
          ))}
        </div>
      </div>

      {/* ═══ Preferences ═══ */}
      <div className="rounded-2xl border border-white/10 bg-black/30 p-4">
        <p className={sectionTitle}><Cpu className="h-3.5 w-3.5" /> Preferences</p>

        {/* Start at login */}
        <button
          onClick={() => patchSettings({ startAtLogin: !settings.startAtLogin })}
          className="mt-3 flex w-full items-center justify-between rounded-xl border border-white/10 bg-black/40 px-3.5 py-3 text-[12px] text-white/75 transition-all hover:border-white/25"
        >
          <span className="flex items-center gap-2"><Power className="h-4 w-4 text-white/50" /> Start NIMO at login</span>
          <span className={`relative h-5 w-9 shrink-0 rounded-full transition-colors ${settings.startAtLogin ? 'bg-[#6d7ef2]' : 'bg-white/15'}`}>
            <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-white transition-all ${settings.startAtLogin ? 'left-[18px]' : 'left-0.5'}`} />
          </span>
        </button>

        {/* Shortcuts (read-only display) */}
        <div className="mt-3 rounded-xl border border-white/10 bg-black/40 p-3.5">
          <p className="flex items-center gap-1.5 text-[10px] uppercase tracking-[0.16em] text-white/40"><Keyboard className="h-3.5 w-3.5" /> Global shortcuts</p>
          <div className="mt-2 space-y-1.5 text-[12px]">
            <div className="flex items-center justify-between">
              <span className="text-white/60">Show / hide command bar</span>
              <kbd className="rounded-md border border-white/15 bg-black/60 px-2 py-0.5 font-mono text-[11px] text-[#a9b8ff]">{settings.shortcuts.commandBar}</kbd>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-white/60">Open dashboard</span>
              <kbd className="rounded-md border border-white/15 bg-black/60 px-2 py-0.5 font-mono text-[11px] text-[#a9b8ff]">{settings.shortcuts.dashboard}</kbd>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}