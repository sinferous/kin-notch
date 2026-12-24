// Voice: what Kin hears while the user talks to it with the system-wide key (Kin's feed, event
// `voice`). Two parts: a small label and the last words, at most two lines. During the countdown
// before Kin sends, one bar runs out. CPU: the bar is one 3 s animation; nothing loops.
import { SHAPES } from './geometry'

export type VoicePhase = 'listening' | 'finishing' | 'countdown' | 'sent' | 'held' | 'cancelled' | 'error'
export interface Voice {
  phase: VoicePhase
  chat: string
  text: string
  ms: number
}

const PHASES = ['listening', 'finishing', 'countdown', 'sent', 'held', 'cancelled', 'error']
const MIN_W = 150
const MAX_W = 430
const LINE_H = 18

// Picked at random when a message starts, never the same twice in a row.
const LISTENING = ["I'm listening", 'All ears', 'Listening', 'Tell me']
const FINISHING = ['Got it', 'One moment', 'Writing it down']
const SENT = ['Sent', 'On its way', 'Off it goes']
const CANCELLED = ['Never mind', 'Dropped it', 'Cancelled']

const $ = (id: string) => document.getElementById(id) as HTMLElement
const label = $('voice-label')
const words = $('voice-words')
const line = words.firstElementChild as HTMLElement
const layer = label.closest<HTMLElement>('.layer')!
const bar = $('voice-bar')

let lastWord: Record<string, string> = {}
function pick(kind: string, list: string[]): string {
  const choices = list.filter((s) => s !== lastWord[kind])
  return (lastWord[kind] = choices[Math.floor(Math.random() * choices.length)])
}

/** Kin's event as a state; null means Kin does not listen any more. */
export function readVoice(d: Record<string, unknown>): Voice | null {
  if (!PHASES.includes(String(d.phase))) return null
  return {
    phase: d.phase as VoicePhase,
    chat: String(d.chat ?? '').slice(0, 60),
    text: String(d.text ?? ''),
    ms: Number(d.ms) || 3000,
  }
}

function labelFor(v: Voice): string {
  const to = v.chat ? ` to ${v.chat}` : ''
  switch (v.phase) {
    case 'listening':
      return pick('listening', LISTENING) + (v.chat ? ` · ${v.chat}` : '')
    case 'finishing':
      return pick('finishing', FINISHING)
    case 'countdown':
      return `Sending${to} · Esc to stop`
    case 'sent':
      return pick('sent', SENT) + to
    case 'held':
      return v.chat ? `Not sent yet · ${v.chat}` : 'Not sent yet'
    case 'cancelled':
      return pick('cancelled', CANCELLED)
    case 'error':
      return ''
  }
}

let phase: VoicePhase | null = null
let countdown: Animation | null = null

/** Writes the texts and sets the voice pill's size: it hugs its words. */
export function drawVoice(v: Voice | null, measure: CanvasRenderingContext2D): void {
  if (!v) {
    phase = null
    countdown?.cancel()
    return
  }
  if (v.phase !== phase) {
    phase = v.phase
    label.textContent = labelFor(v)
    label.hidden = !label.textContent
    layer.dataset.phase = v.phase
    countdown?.cancel()
    countdown =
      v.phase === 'countdown'
        ? bar.animate([{ transform: 'scaleX(1)' }, { transform: 'scaleX(0)' }], { duration: v.ms, fill: 'forwards' })
        : null
  }
  line.textContent = v.text
  words.hidden = !v.text
  const s = SHAPES.voice
  measure.font = getComputedStyle(label).font
  const labelW = measure.measureText(label.textContent ?? '').width
  measure.font = getComputedStyle(line).font
  const textW = measure.measureText(v.text).width
  s.w = Math.min(MAX_W, Math.max(MIN_W, s.padL + Math.ceil(Math.max(labelW, textW)) + 4 + s.padR))
  // While the user speaks the pill only grows, so it does not twitch as words are corrected.
  const lines = v.text ? (textW > s.w - s.padL - s.padR - 2 ? 2 : 1) : 0
  s.h = (label.hidden ? 26 : 44) + lines * LINE_H - (label.hidden && lines ? 0 : lines ? 2 : 0)
  s.r = Math.min(26, s.h / 2)
  s.ey = s.h / 2
}
