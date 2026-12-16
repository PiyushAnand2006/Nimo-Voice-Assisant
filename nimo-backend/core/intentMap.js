/**
 * core/intentMap.js
 * Ordered list of local intents. The command parser walks this list in order;
 * the FIRST intent whose pattern matches wins. The catch-all `ai_query`
 * intent must always be last so unmatched text falls through to Claude.
 *
 * Each `params` function receives the regex match object and returns the
 * extracted params object passed to dispatchIntent().
 *
 * ORDERING RULE: More specific intents (get_time, get_date, set_timer,
 * set_volume, volume_*) MUST appear before broader catchers like web_search
 * and the trailing ai_query, otherwise greedy patterns mask them.
 */

const constants = require('../config/constants')

const ints = [
  // --- Most specific first ---------------------------------------------

  {
    // Image search must come BEFORE play_music so "show me images of X" or a
    // misheard "play images" doesn't get sent to YouTube.
    name: 'image_search',
    patterns: [
      /(?:show|find|search|look|get|give|open|play)(?:\s+me)?\s+(?:some\s+)?(?:pictures|photos|images|image|pics)\s+(?:of|for|about|on)?\s*(.+)?/i,
      /(?:show|find|search|look|get|give|open|play)(?:\s+me)?\s+(.+?)\s+(?:pictures|photos|images|image|pics)/i,
      /image\s+search(?:\s+for)?\s+(.+)/i,
      /google\s+images?(?:\s+for)?\s+(.+)/i
    ],
    params: (m) => {
      const raw = (m[1] || '').trim()
      // If no subject captured (e.g. bare "show images"), default to a generic query.
      return { query: raw || 'images' }
    },
    // Don't let a bare "play images" fall through here; only image-y phrasing.
    exclude: (transcript) => !/(image|images|picture|pictures|photo|photos|pics)/i.test(transcript)
  },
  {
    name: 'play_music',
    patterns: [/play (.+)/i, /put on (.+)/i, /listen to (.+)/i],
    params: (m) => ({ query: m[1].trim() }),
    // "play images / play video / play cat" should NOT open YouTube.
    exclude: (transcript) => /(image|images|picture|pictures|photo|photos|pics|video|videos|movie|movies|clip|clips)/i.test(transcript)
  },
  {
    name: 'open_youtube',
    patterns: [/open youtube/i, /go to youtube/i, /launch youtube/i, /open up youtube/i, /youtube\s+app/i, /^youtube$/i],
    // Avoid stealing "open <app>" commands that are not about YouTube.
    exclude: (transcript) => !/youtube/i.test(transcript)
  },
  {
    name: 'music_next',
    patterns: [/next song/i, /next track/i, /skip(?: this| the)? song/i, /skip(?: to)? the next/i, /play next/i, /next\b/i],
    exclude: (transcript) => /youtube|spotify|app|tab/i.test(transcript)
  },
  {
    name: 'music_previous',
    patterns: [/previous song/i, /previous track/i, /last song/i, /go back(?: a)? song/i, /play previous/i, /back(?: a)? track/i],
    exclude: (transcript) => /youtube|spotify|app|tab/i.test(transcript)
  },
  {
    name: 'music_pause',
    patterns: [/pause(?: the)? music/i, /pause(?: the)? song/i, /pause(?: the)? playback/i, /pause/i],
    exclude: (transcript) => /youtube|spotify|app|tab|timer|after/i.test(transcript)
  },
  {
    name: 'music_resume',
    patterns: [/resume(?: the)? music/i, /continue(?: the)? music/i, /resume(?: the)? song/i, /unpause/i, /play(?: the)? music/i, /start(?: the)? music/i, /play again/i, /resume/i],
    exclude: (transcript) => /youtube|spotify|app|tab|next|previous|on |search|for /i.test(transcript)
  },
  {
    name: 'set_timer',
    // Matches:
    //   "set timer for 5 minutes"
    //   "start a timer for 3 minutes and 30 seconds"
    //   "timer for 10 min"
    // Minutes-unit is required (min|minute|minutes). Seconds clause optional.
    // Order matters: examine "and a half" first so the seconds clause does not swallow it.
    patterns: [
      /(?:set|start)(?:\s+a)?\s+timer(?:\s+for)?\s+(\d+)\s*(?:minutes?|mins?)\s+and\s+a\s+half/i,
      /(?:set|start)(?:\s+a)?\s+timer(?:\s+for)?\s+(\d+)\s+(?:minutes?|mins?)\s+and\s+(\d+)\s*(?:seconds?|secs?)/i,
      /(?:set|start)(?:\s+a)?\s+timer(?:\s+for)?\s+(\d+)\s*(?:minutes?|mins?)/i
    ],
    params: (m) => {
      const mins = parseInt(m[1], 10) || 0
      const secs = parseInt(m[2] || '0', 10) || 0
      let total = mins + secs / 60
      if (/a\s+half/i.test(m[0])) total += 0.5
      return { minutes: total }
    }
  },
  {
    name: 'get_time',
    patterns: [/what(?:'s| is) the time/i, /what time is it/i, /current time/i, /time now/i, /tell me the time/i]
  },
  {
    name: 'get_date',
    patterns: [/what(?:'s| is) (?:today's )?date/i, /what day is it/i, /what(?:'s| is)(?: the)? date/i, /tell me the date/i]
  },
  {
    name: 'volume_up',
    patterns: [/volume up/i, /louder/i, /turn it up/i, /increase volume/i, /raise the volume/i]
  },
  {
    name: 'volume_down',
    patterns: [/volume down/i, /quieter/i, /turn it down/i, /decrease volume/i, /lower the volume/i]
  },
  {
    name: 'set_volume',
    patterns: [/set volume to (\d+)/i, /volume(?: to)? (\d+)/i, /turn volume to (\d+)/i],
    params: (m) => ({ value: parseInt(m[1], 10) })
  },
  {
    name: 'screenshot',
    patterns: [/take a screenshot/i, /screenshot/i, /capture screen/i, /grab the screen/i]
  },
  {
    name: 'get_weather',
    patterns: [/weather(?: in| for)? (.+)/i, /how(?:'s| is) the weather/i, /temperature(?: in| for)? (.+)/i],
    params: (m) => ({ city: m[1]?.trim() || null })
  },
  {
    name: 'stop',
    patterns: [/^stop$/i, /^cancel$/i, /never mind/i, /forget it/i, /shut up/i]
  },

  // --- Opensky-style local commands (before broader catchers) -------------

  {
    name: 'scroll_down',
    patterns: [/^scroll\s+down(?:\s+(\d+|a\s+bit|a\s+little))?\s*$/i],
    params: (m) => {
      const raw = m[1]
      let amount = 600
      if (!raw) amount = 600
      else if (/a\s+bit/i.test(raw) || /a\s+little/i.test(raw)) amount = 200
      else amount = Math.min(3000, Math.max(1, parseInt(raw, 10) || 600))
      return { direction: 'down', amount }
    }
  },
  {
    name: 'scroll_up',
    patterns: [/^scroll\s+up(?:\s+(\d+|a\s+bit|a\s+little))?\s*$/i],
    params: (m) => {
      const raw = m[1]
      let amount = 600
      if (!raw) amount = 600
      else if (/a\s+bit/i.test(raw) || /a\s+little/i.test(raw)) amount = 200
      else amount = Math.min(3000, Math.max(1, parseInt(raw, 10) || 600))
      return { direction: 'up', amount }
    }
  },
  {
    name: 'scroll_to_top',
    patterns: [/^scroll\s+to\s+the\s+top\s*$/i],
    params: () => ({ to: 'top' })
  },
  {
    name: 'scroll_to_bottom',
    patterns: [/^scroll\s+to\s+the\s+bottom\s*$/i],
    params: () => ({ to: 'bottom' })
  },
  {
    name: 'new_tab',
    patterns: [/^new\s+tab\s*$/i, /^open\s+a\s+new\s+tab\s*$/i],
    params: () => ({})
  },
  {
    name: 'reopen_tab',
    patterns: [/^reopen\s+closed\s+tab\s*$/i],
    params: () => ({})
  },
  {
    name: 'next_tab',
    patterns: [/^next\s+tab\s*$/i],
    params: () => ({})
  },
  {
    name: 'previous_tab',
    patterns: [/^previous\s+tab\s*$/i],
    params: () => ({})
  },
  {
    name: 'switch_tab',
    patterns: [/^switch\s+to\s+tab\s+(\d+)\s*$/i],
    params: (m) => ({ tab: Math.min(9, Math.max(1, parseInt(m[1], 10))) })
  },
  {
    name: 'last_tab',
    patterns: [/^last\s+tab\s*$/i],
    params: () => ({})
  },
  {
    name: 'go_back',
    patterns: [/^go\s+back\s*$/i],
    params: () => ({})
  },
  {
    name: 'go_forward',
    patterns: [/^go\s+forward\s*$/i],
    params: () => ({})
  },
  {
    name: 'address_bar',
    patterns: [/^address\s+bar\s*$/i],
    params: () => ({})
  },
  {
    name: 'find_on_page',
    patterns: [/^find\s+on\s+page\s*$/i],
    params: () => ({})
  },
  {
    name: 'zoom_in',
    patterns: [/^zoom\s+in\s*$/i],
    params: () => ({})
  },
  {
    name: 'zoom_out',
    patterns: [/^zoom\s+out\s*$/i],
    params: () => ({})
  },
  {
    name: 'reset_zoom',
    patterns: [/^reset\s+zoom\s*$/i],
    params: () => ({})
  },
  {
    name: 'type_text_cmd',
    patterns: [/^type\s+(.+)\s*$/i],
    params: (m) => ({ text: m[1].trim() }),
    exclude: (transcript) => /type\s*$/i.test(transcript)
  },
  {
    name: 'press_keys_cmd',
    patterns: [/^press\s+(.+)\s*$/i],
    params: (m) => ({ keys: m[1].trim() })
  },
  {
    name: 'label_cmd',
    patterns: [/^label\s+(.+)\s*$/i],
    params: (m) => ({ text: m[1].trim() })
  },
  {
    name: 'record_cmd',
    patterns: [/^record\s+(\d+)\s*$/i],
    params: (m) => ({ seconds: Math.min(15, Math.max(1, parseInt(m[1], 10))) })
  },
  {
    name: 'show_numbers',
    patterns: [/^show\s+numbers\s*$/i],
    params: () => ({})
  },
  {
    name: 'hide_numbers',
    patterns: [/^hide\s+numbers\s*$/i],
    params: () => ({})
  },
  {
    name: 'click_number',
    patterns: [/^click\s+(\d+)\s*$/i],
    params: (m) => ({ number: parseInt(m[1], 10) })
  },
  {
    name: 'save_workflow',
    patterns: [/^save\s+workflow\s+(\S+)\s+(\[.*\])\s*$/i],
    params: (m) => {
      let steps = []
      try { steps = JSON.parse(m[2]) } catch { steps = [] }
      return { name: m[1], steps }
    }
  },
  {
    name: 'list_workflows',
    patterns: [/^list\s+workflows\s*$/i],
    params: () => ({})
  },
  {
    name: 'delete_workflow',
    patterns: [/^delete\s+workflow\s+(\S+)\s*$/i],
    params: (m) => ({ name: m[1] })
  },
  {
    name: 'run_workflow',
    patterns: [/^run\s+workflow\s+(\S+)(?:\s+with\s+(.+))?\s*$/i],
    params: (m) => ({ name: m[1], input: m[2] })
  },

  // --- Broader catchers (after specific) -------------------------------

  {
    name: 'open_folder',
    patterns: [
      /open\s+(?:my\s+)?(downloads|documents|desktop|pictures|videos|music)(?:\s+folder)?/i,
      /open\s+(?:the\s+)?(downloads|documents|desktop|pictures|videos|music)(?:\s+folder)?/i
    ],
    params: (m) => ({ folder: m[1].toLowerCase() })
  },
  {
    name: 'open_app',
    patterns: [/open (.+)/i, /launch (.+)/i, /start (.+)/i],
    // Avoid treating "start a timer for 5 minutes" as app launch; let set_timer win.
    params: (m) => ({ appName: m[1].trim() }),
    exclude: (transcript) => /timer|alarm|meeting/i.test(transcript)
  },
  {
    // NOTE: deliberately omits the greedy "what's X" pattern — that is handled
    // by the trailing ai_query catch-all so questions like "what's the capital
    // of France" get a conversational answer from Claude instead of a web
    // search, which is more in keeping with NIMO's personality.
    name: 'web_search',
    patterns: [/search(?: for)? (.+)/i, /google (.+)/i, /look up (.+)/i, /find (?:me )?(?:info about|information about) (.+)/i],
    params: (m) => ({ query: m[1].trim() })
  },

  // --- Catch-all — MUST be last ----------------------------------------

  {
    name: 'ai_query',
    patterns: [/.+/],
    params: (m) => ({ text: m.input.trim() })
  }
]

// Internal helper: strip a leading wake word ("hey nimo, ...") if present.
function stripWake(text) {
  const ww = constants.WAKE_WORD.toLowerCase()
  const lower = text.toLowerCase()
  if (lower.startsWith(ww)) {
    return text.slice(ww.length).replace(/^[,\s]+/, '').trim()
  }
  return text.trim()
}

module.exports = { intents: ints, stripWake }
