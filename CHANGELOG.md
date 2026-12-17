# Changelog

All notable changes to NIMO are listed here.

## [1.1.0] — 2026-12-17

### Added
- **Local commands** that run without an AI model: open apps and folders, scroll, browser tab and zoom controls, find on page, type text, press key combos, labels, screenshots, recording, and numbered navigation.
- **Numbered navigation**: "show numbers" labels the controls in the active window, and "click N" clicks one. Uses Windows UI Automation, with a vision fallback.
- **Saved workflows**: save a named sequence of local commands, run it again with inputs, list it, or delete it.
- **Multi-provider AI**: choose Google Gemini, OpenAI, OpenRouter, or local Ollama in Settings. You can also set a custom base URL and model.
- **Settings panel**: configure the connection, API keys, approval level, pointer tolerance, language, start-at-login, and global shortcuts.
- **Command bar**: a small always-on-top bar for quick commands. Toggle it with `Ctrl+Space` by default.
- **Approval policy levels**: `sensitive` (default), `clicks`, or `never`.
- **Pointer guard**: keeps computer-control clicks stable.
- **Tests** for the approval policy, multi-provider LLM client, local commands, preferences store, and workflow store.

### Changed
- The agent now checks local commands before it asks the model.
- The HTTP API has new routes for settings, provider models, control mode, and approval.
- The Electron main process applies saved preferences at startup. This includes start-at-login and global shortcuts.
- The OS server proxy now validates every backend target before it forwards a request.

### Security
- Local commands that type text, press keys, click numbered controls, or record go through the approval gate.
- Workflow runs block recursive calls.

## [1.0.0] — 2026-11-03

### Added
- Initial release of NIMO: a floating desktop companion with a Gemini function-calling agent, screen vision, computer control, gated file writes, voice (Gemini speech-to-text and ElevenLabs TTS), a full-screen character stage, and a Windows installer.
