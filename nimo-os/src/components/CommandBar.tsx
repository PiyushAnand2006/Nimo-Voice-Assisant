/**
 * components/CommandBar.tsx
 * Opensky-style compact command bar: a small, always-available input bar
 * that hovers at the top of the screen. The user presses Ctrl+Space (or
 * clicks the tray icon) to show it, types or speaks a request, and gets an
 * immediate answer. Built-in local commands (scroll, tabs, open apps, etc.)
 * run without asking a model.
 *
 *   - Drag the bar by its handle to reposition.
 *   - Press Enter to submit, Escape to hide.
 *   - Shows a transcript whisper while listening.
 *   - Shows a response bubble below the bar after each answer.
 */

import React, { useCallback, useEffect, useRef, useState } from 'react'
import { Mic, MicOff, X, CheckCircle2, XCircle, Loader2, Radio, Send, LayoutDashboard } from 'lucide-react'
import { useNimoAgent } from '../hooks/useNimoAgent'

const BAR_HEIGHT = 52

export default function CommandBar() {
  const {
    bridge,
    faceState,
    caption,
    setCaption,
    needsClarification,
    busy,
    transcript,
    pendingApproval,
    approve,
    ask,
    speak,
    voiceEnabled,
    setVoiceEnabled,
    silentMode,
    setSilentMode,
    mouse
  } = useNimoAgent({ autoVoice: true, sessionId: 'command-bar', listenPushes: false })

  const [draft, setDraft] = useState('')
  const [inputOpen, setInputOpen] = useState(false)

  // Position: persisted to localStorage so dragging survives reloads.
  const [pos, setPos] = useState(() => {
    try {
      const saved = localStorage.getItem('nimo-bar-pos')
      return saved ? JSON.parse(saved) : { x: 100, y: 40 }
    } catch {
      return { x: 100, y: 40 }
    }
  })
  const [dragging, setDragging] = useState(false)
  const dragStart = useRef({ x: 0, y: 0, clientX: 0, clientY: 0 })

  const onMouseDown = (e: React.MouseEvent) => {
    if (e.target instanceof HTMLElement && (e.target as HTMLElement).dataset.drag === 'handle') {
      e.preventDefault()
      setDragging(true)
      dragStart.current = { x: pos.x, y: pos.y, clientX: e.clientX, clientY: e.clientY }
    }
  }

  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      if (!dragging) return
      setPos({
        x: dragStart.current.x + e.clientX - dragStart.current.clientX,
        y: dragStart.current.y + e.clientY - dragStart.current.clientY
      })
    }
    const onUp = () => {
      setDragging(false)
      localStorage.setItem('nimo-bar-pos', JSON.stringify(pos))
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
    return () => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
  }, [dragging, pos])

  // Submit the draft as a command.
  const submitDraft = useCallback((e?: React.FormEvent) => {
    if (e) e.preventDefault()
    if (!draft.trim()) return
    const q = draft
    setDraft('')
    setInputOpen(false)
    ask(q)
  }, [draft, ask])

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      setDraft('')
      setInputOpen(false)
      // Hide the bar via Electron
      bridge?.windowControl?.('hide')
    } else if (e.key === 'Enter' && !e.shiftKey) {
      submitDraft()
    }
  }

  // Global Ctrl+Space toggle (handled by Electron main via globalShortcut)
  // Here we just listen for the state-event and voice toggle.

  const showBar = true // always shown in this view
  const bubbleVisible = Boolean(caption || busy)
  const responseText = caption || ''

  return (
    <div
      className="fixed z-[999999] flex flex-col items-center"
      style={{
        left: pos.x,
        top: pos.y,
        width: 360,
        userSelect: 'none'
      }}
      onMouseDown={onMouseDown}
    >
      {/* ═══ Bar handle + mic + input ═══ */}
      <div
        className="flex items-center gap-2 rounded-full border border-white/20 bg-[#0a0e24]/90 backdrop-blur-md px-3 py-2 shadow-2xl"
        style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
      >
        <div data-drag="handle" className="h-2 w-2 rounded-full bg-white/30 cursor-grab active:cursor-grabbing" />

        <button
          onClick={() => {
            setVoiceEnabled(!voiceEnabled)
            if (!voiceEnabled) speak('Voice on. Say hey NIMO!', 'happy')
          }}
          className={`p-1.5 rounded-full transition-colors ${voiceEnabled ? 'text-[#5eead4]' : 'text-white/55 hover:text-white'}`}
          title={voiceEnabled ? 'Voice on — click to mute' : 'Muted — click to listen'}
        >
          {voiceEnabled ? <Mic className="h-4 w-4" /> : <MicOff className="h-4 w-4" />}
        </button>

        <form
          onSubmit={submitDraft}
          className="flex flex-1 items-center gap-2 min-w-0"
          style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
        >
          <input
            autoFocus
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={needsClarification ? 'type your answer…' : 'ask NIMO to do anything…'}
            className="flex-1 bg-transparent border-none text-[13px] text-white outline-none placeholder:text-white/30"
          />
          <button
            type="submit"
            disabled={busy || !draft.trim()}
            className={`p-1.5 rounded-full transition-all active:scale-90 ${
              busy || !draft.trim()
                ? 'text-white/20'
                : 'text-[#6d7ef2] hover:text-[#a9b8ff]'
            }`}
          >
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
          </button>
        </form>

        {bridge && (
          <button
            onClick={() => bridge.windowControl?.('open-dashboard')}
            className="p-1.5 rounded-full text-white/40 hover:text-white transition-colors"
            title="Open dashboard"
          >
            <LayoutDashboard className="h-4 w-4" />
          </button>
        )}

        <button
          onClick={() => bridge?.windowControl?.('hide')}
          className="p-1.5 rounded-full text-white/40 hover:text-white transition-colors"
          title="Hide bar"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* ═══ Live transcript whisper ═══ */}
      {voiceEnabled && transcript && !bubbleVisible && (
        <div className="mt-1 truncate px-3 text-center text-[10px] italic text-white/60 drop-shadow-[0_1px_4px_rgba(0,0,0,0.9)]">
          “{transcript}”
        </div>
      )}

      {/* ═══ Response bubble ═══ */}
      {bubbleVisible && (
        <div className="mt-2 relative">
          <div
            className="rounded-2xl border border-[#6d7ef2]/30 bg-[#0d1b3d]/90 px-4 py-3 text-[13px] leading-relaxed text-white/90 shadow-[0_10px_30px_rgba(2,6,20,0.8)]"
            style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
          >
            {needsClarification && (
              <p className="mb-1.5 flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-[0.2em] text-amber-400">
                <Radio className="h-3 w-3 animate-pulse" /> NIMO needs your answer
              </p>
            )}
            {busy ? (
              <span className="flex gap-1 py-1">
                {[0, 1, 2].map((i) => (
                  <span key={i} className="h-1.5 w-1.5 rounded-full bg-[#a9b8ff]" style={{ animation: `thinkBounce 0.9s ${i * 0.15}s infinite` }} />
                ))}
              </span>
            ) : (
              responseText
            )}
          </div>

          {/* Approval card */}
          {pendingApproval && (
            <div className="mt-2 rounded-2xl border border-amber-400/50 bg-[#221503]/95 p-3 shadow-[0_10px_30px_rgba(2,6,20,0.8)]">
              <p className="flex items-center gap-1.5 text-[9px] font-bold uppercase tracking-[0.18em] text-amber-400">
                <Radio className="h-3 w-3 animate-pulse" /> Approval needed
              </p>
              <p className="mt-1 text-[11px] leading-relaxed text-amber-100">{pendingApproval.summary}</p>
              <div className="mt-2 flex gap-2">
                <button
                  onClick={() => approve(pendingApproval.id, true)}
                  disabled={busy}
                  className="flex-1 items-center justify-center gap-1 rounded-lg bg-[#5eead4]/15 py-1.5 text-[10px] font-bold uppercase tracking-wider text-[#5eead4] transition-all hover:bg-[#5eead4]/25 active:scale-95 disabled:opacity-40"
                >
                  <CheckCircle2 className="h-3 w-3" /> Approve
                </button>
                <button
                  onClick={() => approve(pendingApproval.id, false)}
                  disabled={busy}
                  className="flex-1 items-center justify-center gap-1 rounded-lg bg-red-500/10 py-1.5 text-[10px] font-bold uppercase tracking-wider text-red-300 transition-all hover:bg-red-500/20 active:scale-95 disabled:opacity-40"
                >
                  <XCircle className="h-3 w-3" /> Decline
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Silent mode type input */}
      {silentMode && inputOpen && (
        <div className="mt-2 rounded-full border border-[#6d7ef2]/40 bg-[#0a0e24]/95 px-4 py-2.5 shadow-[0_14px_36px_rgba(2,6,20,0.6)]">
          <form onSubmit={submitDraft} className="flex items-center gap-2">
            <span className="font-mono text-[10px] font-bold text-[#a9b8ff]">nimo$</span>
            <input
              autoFocus
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              placeholder="type your task…"
              className="flex-1 bg-transparent text-[12px] text-white outline-none placeholder:text-white/25"
              onKeyDown={handleKeyDown}
            />
            <button
              type="submit"
              className="rounded-full bg-[#6d7ef2]/20 px-2.5 text-[#a9b8ff] transition-all hover:bg-[#6d7ef2]/30 disabled:opacity-40"
              disabled={!draft.trim()}
            >
              <Send className="h-4 w-4" />
            </button>
          </form>
        </div>
      )}
    </div>
  )
}
