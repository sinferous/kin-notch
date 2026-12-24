import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { Eyes } from './eyes'
import { Focus } from './focus'
import { Music } from './music'
import { pillRect, SHAPES, type Shape, type State } from './geometry'
import { Spring } from './spring'
import { drawVoice, readVoice, type Voice } from './voice'

// The window is fixed at 460 x 240 (tauri.conf.json). At macOS login the page can load before
// its hidden window has a size, so fall back to that size and lay out again when it changes.
const WIN_W = 460
const WIN_H = 240
let W = window.innerWidth || WIN_W
let H = window.innerHeight || WIN_H

const pill = document.getElementById('pill') as HTMLDivElement
const eyes = document.getElementById('eyes') as HTMLDivElement
const layers = new Map<string, HTMLElement>()
for (const el of document.querySelectorAll<HTMLElement>('.layer')) layers.set(el.dataset.layer!, el)

// ---------- layout, at start-up (and again if the window size changes) ----------
// Each layer sits where its state's pill will be; during motion it only fades and moves.
function layout(): void {
  for (const [name, el] of layers) {
    const s = SHAPES[name as State]
    const r = pillRect(s, W)
    if (name === 'card') {
      el.style.left = `${r.x + s.padL}px`
      el.style.top = '40px'
      el.style.width = `${s.w - s.padL - s.padR}px`
    } else {
      el.style.left = `${r.x + s.padL}px`
      el.style.top = '0px'
      el.style.width = `${s.w - s.padL - s.padR}px`
      el.style.height = `${s.h}px`
    }
  }
}
layout()
// The eyes' box is fixed by CSS (two 9 px eyes, 13 px apart, 15 px tall); offsetWidth is 0
// while the window has no size, so never let that put the eyes off-centre.
const EYES_W = eyes.offsetWidth || 31
const EYES_H = eyes.offsetHeight || 15

// ---------- springs ----------
const rest = SHAPES.rest
const shape = {
  w: new Spring(rest.w),
  h: new Spring(rest.h),
  r: new Spring(rest.r),
}
const eye = {
  x: new Spring(W / 2, 300, 26),
  y: new Spring(rest.ey, 300, 26),
  s: new Spring(rest.es, 300, 26),
}
const all = [...Object.values(shape), ...Object.values(eye)]
// Declared before `kick` uses it; the eyes add their own springs below.
let face: Eyes | null = null

let lastClip = ''
let lastEyes = ''
function render(): void {
  const w = shape.w.value
  const h = shape.h.value
  const r = Math.max(0, shape.r.value)
  const side = (W - w) / 2
  const clip = `inset(0px ${side.toFixed(2)}px ${(H - h).toFixed(2)}px ${side.toFixed(2)}px round 0 0 ${r.toFixed(2)}px ${r.toFixed(2)}px)`
  if (clip !== lastClip) pill.style.clipPath = lastClip = clip
  const pos = `translate(${(eye.x.value - EYES_W / 2).toFixed(2)}px, ${(eye.y.value - EYES_H / 2).toFixed(2)}px) scale(${eye.s.value.toFixed(4)})`
  if (pos !== lastEyes) eyes.style.transform = lastEyes = pos
  face?.render()
}

let running = false
let last = 0
let frame = 0
let watchdog = 0
/** Next frame. WKWebView can hold requestAnimationFrame for a window it thinks is hidden
 *  (macOS, at login), which froze the eyes nearly shut; then a timer steps the springs. */
function schedule(): void {
  frame = requestAnimationFrame(tick)
  window.clearTimeout(watchdog)
  watchdog = window.setTimeout(() => {
    cancelAnimationFrame(frame)
    tick(performance.now())
  }, 100)
}
function tick(now: number): void {
  window.clearTimeout(watchdog)
  const dt = Math.min(Math.max(0, now - last) / 1000, 1 / 30)
  last = now
  let moving = false
  for (const s of all) if (s.step(dt)) moving = true
  render()
  if (moving || face?.busy()) schedule()
  else running = false
}
function kick(): void {
  if (running) return
  running = true
  last = performance.now()
  schedule()
}

/** Writes every style again (the caches skip unchanged ones) and restarts the frame loop. */
function repaint(): void {
  const w = window.innerWidth || WIN_W
  const h = window.innerHeight || WIN_H
  if (w !== W || h !== H) {
    W = w
    H = h
    layout()
    const s = SHAPES[current]
    shape.w.value = shape.w.target
    eye.x.target = current === 'rest' || current === 'card' ? W / 2 : pillRect(s, W).x + s.ex
    eye.x.value = eye.x.target
    void invoke('set_hit_rect', pillRect(s, W))
  }
  lastClip = ''
  lastEyes = ''
  face?.repaint()
  render()
  cancelAnimationFrame(frame)
  window.clearTimeout(watchdog)
  running = false
  kick()
}

face = new Eyes(eyes, kick)
all.push(...face.springs())
const f = face
const music = new Music(f)

// ---------- states ----------
let current: State = 'rest'
let hovered = false
let cardOpen = false
let alertUntil = 0
let agent: { text: string; kind: 'working' | 'waiting' | 'done' } | null = null
let voice: Voice | null = null
// Focus timer (src/focus.ts). Its callbacks run only after a block starts, so after start-up.
const focus = new Focus(onFocusTick, onFocusEnd)

function decide(): State {
  // The user talks to Kin right now: before everything else.
  if (voice) return 'voice'
  if (cardOpen) return 'card'
  // During focus only Kin's waiting line comes through (it needs you); working and finished wait.
  const focusing = focus.phase !== 'off'
  const kinShows = agent !== null && (agent.kind === 'waiting' || (agent.kind === 'working' && !focusing))
  // A water reminder waits until clicked; Kin's working or waiting line still takes the notch.
  if (alertUntil > Date.now() && !(alertKind === 'water' && kinShows)) return 'alert'
  if (hovered) return 'music'
  if (focusing) return agent?.kind === 'waiting' ? 'agent' : 'focus'
  if (agent) return 'agent'
  return 'rest'
}

function apply(): void {
  const next = decide()
  if (next === current) return
  current = next
  const s: Shape = SHAPES[next]
  const r = pillRect(s, W)
  shape.w.target = s.w
  shape.h.target = s.h
  shape.r.target = s.r
  eye.x.target = next === 'rest' || next === 'card' ? W / 2 : r.x + s.ex
  eye.y.target = s.ey
  eye.s.target = s.es
  for (const [name, el] of layers) el.classList.toggle('on', name === next)
  void invoke('set_hit_rect', r)
  music.setOpen(next === 'music')
  kick()
}

// The agent pill hugs its line: eyes, dot, text, then the same margin on the right, so a short
// line leaves no empty black. A new word springs the width to fit.
const AGENT_MIN_W = 160
const AGENT_MAX_W = 400
const measure = document.createElement('canvas').getContext('2d')!
function sizeAgent(text: string): void {
  const s = SHAPES.agent
  measure.font = getComputedStyle(document.getElementById('agent-text')!).font
  const row = 8 + 12 + Math.ceil(measure.measureText(text).width) // dot + gap + text
  s.w = Math.min(AGENT_MAX_W, Math.max(AGENT_MIN_W, s.padL + row + s.padR))
  const r = pillRect(s, W)
  const el = layers.get('agent')!
  el.style.left = `${r.x + s.padL}px`
  el.style.width = `${s.w - s.padL - s.padR}px`
  if (current !== 'agent') return
  shape.w.target = s.w
  eye.x.target = r.x + s.ex
  void invoke('set_hit_rect', r)
  kick()
}

// The alert pill hugs its text too: eyes, bell, the longer of its two lines, then the margin.
const ALERT_MIN_W = 240
const ALERT_MAX_W = 420
function sizeAlert(title: string, sub: string): void {
  const s = SHAPES.alert
  measure.font = getComputedStyle(document.getElementById('alert-title')!).font
  const t1 = measure.measureText(title).width
  measure.font = getComputedStyle(document.getElementById('alert-sub')!).font
  const t2 = measure.measureText(sub).width
  const row = 34 + 12 + Math.ceil(Math.max(t1, t2)) + 2 // bell + gap + text
  s.w = Math.min(ALERT_MAX_W, Math.max(ALERT_MIN_W, s.padL + row + s.padR))
  const r = pillRect(s, W)
  const el = layers.get('alert')!
  el.style.left = `${r.x + s.padL}px`
  el.style.width = `${s.w - s.padL - s.padR}px`
  // One alert straight after another: the pill is already an alert, so spring to the new width.
  if (current !== 'alert') return
  shape.w.target = s.w
  eye.x.target = r.x + s.ex
  void invoke('set_hit_rect', r)
  kick()
}

/** What Kin hears. The pill follows the words; the eyes listen. */
function setVoice(next: Voice | null): void {
  const was = voice?.phase
  if (next && next.phase !== 'listening' && next.phase === was && next.text === voice?.text) return
  voice = next
  drawVoice(next, measure)
  f.setListening(next?.phase === 'listening')
  if (next?.phase === 'listening' && next.text) f.nod()
  if (next?.phase === 'sent' && was !== 'sent') f.happy()
  if (next?.phase === 'cancelled' && was !== 'cancelled') f.blink()
  if (next) {
    const s = SHAPES.voice
    const r = pillRect(s, W)
    const el = layers.get('voice')!
    el.style.left = `${r.x + s.padL}px`
    el.style.width = `${s.w - s.padL - s.padR}px`
    el.style.height = `${s.h}px`
    if (current === 'voice') {
      shape.w.target = s.w
      shape.h.target = s.h
      shape.r.target = s.r
      eye.x.target = r.x + s.ex
      eye.y.target = s.ey
      void invoke('set_hit_rect', r)
      kick()
    }
  }
  apply()
}

// ---------- inputs ----------
let hoverTimer = 0
let leaveTimer = 0
// Shy: the cursor rests on the pill for 2 s without a click (it feels watched), at most once a minute.
const SHY_AFTER = 2000
const SHY_EVERY = 60_000
let shyTimer = 0
let lastShy = -SHY_EVERY
function setPointer(over: boolean): void {
  clearTimeout(hoverTimer)
  clearTimeout(leaveTimer)
  clearTimeout(shyTimer)
  if (over) {
    shyTimer = window.setTimeout(() => {
      if (performance.now() - lastShy < SHY_EVERY) return
      lastShy = performance.now()
      f.shy()
    }, SHY_AFTER)
  }
  if (over) {
    // A short dwell, so the cursor passing by does not open the pill.
    hoverTimer = window.setTimeout(() => {
      hovered = true
      apply()
    }, 90)
  } else {
    leaveTimer = window.setTimeout(() => {
      hovered = false
      cardOpen = false
      apply()
    }, 320)
  }
}

/** What a click on the alert shows in Kin; null for test alerts. */
type KinOpen = { what: 'reminders' | 'meeting' | 'app'; key?: string }
let alertTimer = 0
let alertOpen: KinOpen | null = null
/** What the alert on screen is: a click on water or focus alerts does more than close it. */
type AlertKind = 'kin' | 'water' | 'focus-done' | 'break-done'
let alertKind: AlertKind = 'kin'
/** An alert with this time stays until it is clicked. */
const STICKY = Number.POSITIVE_INFINITY
/** Alerts that came while another one showed; each gets its full time after it. */
type QueuedAlert = [string, string, number, KinOpen | null, AlertKind, boolean?]
const alertQueue: QueuedAlert[] = []
/** The water alert on screen, to put back after a Kin alert that cuts in. */
let waterAlert: QueuedAlert | null = null
/** again: an alert shown before (water put back after a Kin alert); not listed in the card twice. */
function showAlert(
  title: string,
  sub: string,
  ms = 5000,
  open: KinOpen | null = null,
  kind: AlertKind = 'kin',
  again = false,
): void {
  if (alertUntil > Date.now()) {
    // The water reminder waits until clicked, so a Kin alert must not queue behind it: the Kin
    // alert shows now and the water reminder comes back after it.
    if (alertKind === 'water' && kind !== 'water' && waterAlert) {
      const [wt, ws, wms, wopen, wkind] = waterAlert
      alertQueue.unshift([wt, ws, wms, wopen, wkind, true])
      alertUntil = 0
    } else {
      alertQueue.push([title, sub, ms, open, kind, again])
      return
    }
  }
  document.getElementById('alert-title')!.textContent = title
  document.getElementById('alert-sub')!.textContent = sub
  sizeAlert(title, sub)
  if (!again) remember(title)
  waterAlert = kind === 'water' ? [title, sub, ms, open, kind] : null
  alertOpen = open
  alertKind = kind
  alertUntil = Date.now() + ms
  clearTimeout(alertTimer)
  // A sticky alert has no timer (setTimeout would treat Infinity as 0).
  if (Number.isFinite(ms)) alertTimer = window.setTimeout(nextAlert, ms + 10)
  apply()
  // Surprised pop, then a look at the alert (it opens to the right of the eyes).
  f.surprise()
  f.glance(1, 0.15, 1400)
}

function nextAlert(): void {
  alertKind = 'kin'
  const next = alertQueue.shift()
  if (next) showAlert(...next)
  else apply()
}

// ---------- card: recent alerts ----------
// The card lists the last few alerts (Kin reminders, meetings, water) with their time, and its
// height follows what it holds, so there is no empty black under the list.
const RECENT_MAX = 3
const recent: Array<{ title: string; at: Date }> = []
const cardList = document.getElementById('card-list')!
const CARD_TOP = 40
const CARD_BOTTOM = 20

function remember(title: string): void {
  if (!title) return
  recent.unshift({ title, at: new Date() })
  recent.length = Math.min(recent.length, RECENT_MAX)
  const rows = recent.map(({ title, at }) => {
    const row = document.createElement('div')
    row.className = 'item'
    const what = document.createElement('span')
    what.className = 'what'
    what.textContent = title
    const when = document.createElement('span')
    when.className = 'when'
    when.textContent = at.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
    row.append(what, when)
    return row
  })
  cardList.replaceChildren(...rows)
  sizeCard()
}

/** The card's height: its content plus the margins, never taller than the window. */
function sizeCard(): void {
  const s = SHAPES.card
  s.h = Math.min(H, CARD_TOP + layers.get('card')!.offsetHeight + CARD_BOTTOM)
  if (current !== 'card') return
  shape.h.target = s.h
  void invoke('set_hit_rect', pillRect(s, W))
  kick()
}
sizeCard()

// ---------- focus timer ----------
// 25 min focus, then 5 min break. While a block runs the closed notch is the eyes and the time
// left; each end is a sticky alert, and its click starts the next block. The card starts and stops it.
const focusTime = document.getElementById('focus-time')!
const focusLayer = layers.get('focus')!
const focusWhat = document.getElementById('focus-what')!
const focusLeft = document.getElementById('focus-left')!
const focusBtn = document.getElementById('focus-btn') as HTMLButtonElement
const FOCUS_IDLE_TEXT = focusWhat.textContent ?? ''

function onFocusTick(): void {
  const on = focus.phase !== 'off'
  const label = on ? focus.label() : ''
  focusTime.textContent = label
  focusLeft.textContent = label
  focusLayer.classList.toggle('break', focus.phase === 'break')
  focusWhat.textContent = focus.phase === 'focus' ? 'Focusing' : focus.phase === 'break' ? 'On a break' : FOCUS_IDLE_TEXT
  focusBtn.textContent = on ? 'Stop' : 'Start focus'
  focusBtn.classList.toggle('quiet', on)
  syncThinking()
  apply()
}

function onFocusEnd(ended: 'focus' | 'break'): void {
  if (ended === 'focus') showAlert('Focus done: take 5', 'Click to start your break', STICKY, null, 'focus-done')
  else showAlert('Break over', 'Click to start the next focus', STICKY, null, 'break-done')
}

focusBtn.addEventListener('click', (e) => {
  e.stopPropagation()
  if (focus.phase !== 'off') {
    focus.stop()
    return
  }
  // Start, and close the card so the notch shows the timer right away.
  cardOpen = false
  hovered = false
  f.happy()
  focus.start('focus')
})

/** The eyes do their working moves only while Kin's working line is on screen. */
function syncThinking(): void {
  f.setThinking(agent?.kind === 'working' && focus.phase === 'off')
}

// The working dot sends out one pulse every 3.6 s (a timer, so no frames run in between).
// Each pulse picks one of six styles (style.css p-*), never the same twice in a row.
const DOT_STYLES = ['ring', 'ripple', 'breathe', 'heart', 'sonar', 'orbit'] as const
/** Longest style (ripple: 1.1 s plus its 0.32 s delay), with a margin. */
const DOT_PULSE_MS = 1600
const agentDot = document.getElementById('agent-dot')!
let ringTimer = 0
let pulseOffTimer = 0
let dotStyle = ''
function ring(): void {
  if (dotStyle) agentDot.classList.remove(`p-${dotStyle}`)
  dotStyle = pickOther([...DOT_STYLES], dotStyle)
  agentDot.classList.add('pulse', `p-${dotStyle}`)
  window.clearTimeout(pulseOffTimer)
  // Remove .pulse after the style ends (animationend fires once per layer, so a timer is simpler).
  pulseOffTimer = window.setTimeout(() => agentDot.classList.remove('pulse'), DOT_PULSE_MS)
  ringTimer = window.setTimeout(ring, 3600)
}

// The notch writes the agent line itself, so it always speaks as Kin, whatever Kin's build sends.
// Working words are picked at random, never the same twice in a row, and change every 8-12 s.
export const WORK_WORDS = [
  'brewing',
  'cooking',
  'tinkering',
  'conjuring',
  'scheming',
  'pondering',
  'crafting',
  'noodling',
  'whipping it up',
  'percolating',
  'simmering',
  'hatching a plan',
  'mulling it over',
  'spinning gears',
  'plotting',
]
const agentText = document.getElementById('agent-text')!
let workWord = ''
let wordTimer = 0
let fadeTimer = 0
let agentCount = 1

function pickWord(): string {
  const choices = WORK_WORDS.filter((w) => w !== workWord)
  workWord = choices[Math.floor(Math.random() * choices.length)]
  return workWord
}

function lineFor(kind: 'working' | 'waiting' | 'done', n: number): string {
  if (kind === 'done') return 'Kin finished'
  if (kind === 'waiting') return n > 1 ? `${n} agents waiting for you` : 'Kin is waiting for you'
  return n > 1 ? `${n} agents ${workWord}…` : `Kin is ${workWord}…`
}

/** A new working word, with a short fade out and in (two transitions, no loop). */
function nextWord(): void {
  agentText.classList.add('swap')
  window.clearTimeout(fadeTimer)
  fadeTimer = window.setTimeout(() => {
    pickWord()
    if (agent?.kind === 'working') {
      agentText.textContent = lineFor('working', agentCount)
      sizeAgent(agentText.textContent)
    }
    agentText.classList.remove('swap')
  }, 180)
  wordTimer = window.setTimeout(nextWord, 8000 + Math.random() * 4000)
}

function setAgent(next: typeof agent): void {
  const was = agent?.kind
  agent = next
  syncThinking()
  if (next?.kind === 'done' && was !== 'done') f.happy()
  if (next?.kind === 'waiting' && was !== 'waiting') {
    f.glance(0, 1, 1200)
    f.blink()
  }
  // Kin sends "N agents ..." when several run; otherwise one.
  agentCount = Number(/^(\d+)\s/.exec(next?.text ?? '')?.[1] ?? 1)
  if (next?.kind === 'working' && was !== 'working') {
    window.clearTimeout(wordTimer)
    pickWord()
    wordTimer = window.setTimeout(nextWord, 8000 + Math.random() * 4000)
  } else if (next?.kind !== 'working') {
    window.clearTimeout(wordTimer)
    window.clearTimeout(fadeTimer)
    agentText.classList.remove('swap')
  }
  if (next) {
    agentText.textContent = lineFor(next.kind, agentCount)
    sizeAgent(agentText.textContent)
    agentDot.className = `dot ${next.kind}`
  }
  window.clearTimeout(ringTimer)
  if (next?.kind === 'working') ring()
  apply()
}

pill.addEventListener('click', (e) => {
  clearTimeout(shyTimer)
  if ((e.target as HTMLElement).closest('.ctl')) return
  if (current === 'card' || current === 'voice') return
  if (current === 'alert') {
    // A click on a Kin alert shows it in Kin (reminders, or the meeting's link).
    if (alertOpen) void invoke('kin_open', { what: alertOpen.what, key: alertOpen.key ?? null })
    // The water reminder: a click means "done"; the next interval starts now.
    if (alertKind === 'water') {
      waterShowing = false
      waterActiveMs = 0
      f.happy()
    }
    // Focus or break ran out: the click starts the next block.
    const startNext = alertKind === 'focus-done' ? 'break' : alertKind === 'break-done' ? 'focus' : null
    alertUntil = 0
    clearTimeout(alertTimer)
    if (startNext) {
      f.happy()
      focus.start(startNext)
    }
    nextAlert()
    return
  }
  f.wink()
  cardOpen = true
  // A timed alert ends here. A sticky one (water, focus end) can be on hold behind Kin's line;
  // it stays, and shows again when the card closes. Clearing it lost the water reminder for good.
  if (Number.isFinite(alertUntil)) alertUntil = 0
  apply()
})

void listen<boolean>('pointer', (e) => setPointer(e.payload))

// Eyes follow the cursor (window CSS pixels, sent by Rust only when it moves).
void listen<[number, number]>('cursor', (e) => {
  const [cx, cy] = e.payload
  f.setCursor(cx - eye.x.value, cy - eye.y.value)
})

// ---------- Water reminder ----------
// Every N minutes of time at the PC (not locked, idle under 5 min) the notch asks for a drink.
// The alert stays until clicked; the click starts the next N minutes. Idle 5-15 min pauses the
// count; locked or idle 15 min or more (a real break) resets it.
// The interval comes from the tray (Rust keeps it); 0 is off.
const WATER_AWAY_S = 5 * 60
const WATER_BREAK_S = 15 * 60
const WATER_LINES = [
  'Time for some water',
  'Sip break: grab your water',
  'Hydration check',
  'Your water misses you',
  'A glass of water, maybe?',
  'Drink up: water time',
  'Quick pause: have some water',
  'Stay fresh: drink some water',
  'Water break, then back to it',
  'Thirsty? Your water is waiting',
  'Little reminder: hydrate',
  'One glass of water, please',
]
const WATER_SUBS = ['Click when you have had some', 'Click once you have had a sip', 'Click when done']
let waterMinutes = 30
let waterActiveMs = 0
let waterShowing = false
let waterLastTick = 0
let waterLine = ''

function pickOther(list: string[], last: string): string {
  const choices = list.filter((s) => s !== last)
  return choices[Math.floor(Math.random() * choices.length)]
}

function showWater(): void {
  if (waterShowing) return
  waterShowing = true
  waterActiveMs = 0
  waterLine = pickOther(WATER_LINES, waterLine)
  showAlert(`💧 ${waterLine}`, pickOther(WATER_SUBS, ''), STICKY, null, 'water')
}

/** Called with each activity report (every 2 s while the notch shows). */
function waterTick(idle: number, locked: boolean): void {
  const now = Date.now()
  const step = waterLastTick ? Math.min(now - waterLastTick, 10_000) : 0
  waterLastTick = now
  if (waterMinutes <= 0 || waterShowing) return
  if (locked || idle >= WATER_BREAK_S) {
    // A real break away from the PC: start the count again when the user is back.
    waterActiveMs = 0
    return
  }
  // A few minutes without input (reading, a video) only pauses the count. Resetting it there
  // meant the reminder almost never came.
  if (idle >= WATER_AWAY_S) return
  waterActiveMs += step
  if (waterActiveMs >= waterMinutes * 60_000) showWater()
}

void invoke<number>('water_get').then((m) => (waterMinutes = m))
void listen<number>('water', (e) => {
  waterMinutes = e.payload
  waterActiveMs = 0
})

// Input idle time and lock state, every 2 s.
void listen<{ idle: number; locked: boolean }>('activity', (e) => {
  f.activity(e.payload.idle, e.payload.locked)
  waterTick(e.payload.idle, e.payload.locked)
})

// ---------- Kin ----------
// Kin's feed (Rust passes each server-sent event on): reminders and meetings, and one agent line.
const KIN_ALERT_MS = 10_000
const DONE_MS = 8000
let doneTimer = 0
function kinAgent(d: { state?: string; text?: string }): void {
  const text = String(d.text ?? '')
  if (d.state === 'working' || d.state === 'waiting') {
    window.clearTimeout(doneTimer)
    setAgent({ text, kind: d.state })
  } else if (d.state === 'done') {
    window.clearTimeout(doneTimer)
    setAgent({ text, kind: 'done' })
    doneTimer = window.setTimeout(() => setAgent(null), DONE_MS)
  } else if (agent?.kind !== 'done') {
    // Idle. Kin sends it right after "finished", which keeps its own 8 s.
    setAgent(null)
  }
}
const kinListen = listen<{ event: string; data: string }>('kin', (e) => {
  let d: Record<string, unknown>
  try {
    d = JSON.parse(e.payload.data)
  } catch {
    return
  }
  if (e.payload.event === 'alert') {
    const open: KinOpen =
      d.kind === 'meeting' && typeof d.key === 'string' ? { what: 'meeting', key: d.key } : { what: 'reminders' }
    showAlert(String(d.title ?? ''), String(d.body ?? ''), KIN_ALERT_MS, open)
  } else if (e.payload.event === 'agent') {
    kinAgent(d)
  } else if (e.payload.event === 'voice') {
    setVoice(readVoice(d))
  }
})
// Kin closed: its agent line goes too.
const linkListen = listen<boolean>('kin-link', (e) => {
  if (!e.payload) setVoice(null)
  if (!e.payload && agent) {
    window.clearTimeout(doneTimer)
    setAgent(null)
  }
})
// Kin sends its agent line at connect and then only on change; the feed can connect before this
// page listens, so ask Rust for the last line once both listeners are ready.
void Promise.all([kinListen, linkListen]).then(() => invoke('kin_refresh'))

// The window starts asleep and wakes with a stretch each time it is shown. Showing also
// repaints everything, in case the page was laid out or drawn while the window was hidden.
void listen('shown', () => {
  repaint()
  window.setTimeout(() => f.wake(), 350)
})
window.addEventListener('resize', () => repaint())

render()
void invoke('set_hit_rect', pillRect(rest, W))
// Ask Rust to show the window once the first frame is drawn.
requestAnimationFrame(() => requestAnimationFrame(() => void invoke('ready')))
