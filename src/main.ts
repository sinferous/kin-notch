import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { Eyes, type WorkMove } from './eyes'
import { Music } from './music'
import { pillRect, SHAPES, type Shape, type State } from './geometry'
import { Spring } from './spring'

const W = window.innerWidth
const H = window.innerHeight

const pill = document.getElementById('pill') as HTMLDivElement
const eyes = document.getElementById('eyes') as HTMLDivElement
const layers = new Map<string, HTMLElement>()
for (const el of document.querySelectorAll<HTMLElement>('.layer')) layers.set(el.dataset.layer!, el)

// ---------- layout, once at start-up ----------
// Each layer sits where its state's pill will be; during motion it only fades and moves.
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
const EYES_W = eyes.offsetWidth
const EYES_H = eyes.offsetHeight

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
function tick(now: number): void {
  const dt = Math.min((now - last) / 1000, 1 / 30)
  last = now
  let moving = false
  for (const s of all) if (s.step(dt)) moving = true
  render()
  if (moving || face?.busy()) requestAnimationFrame(tick)
  else running = false
}
function kick(): void {
  if (running) return
  running = true
  last = performance.now()
  requestAnimationFrame(tick)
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

function decide(): State {
  if (cardOpen) return 'card'
  if (alertUntil > Date.now()) return 'alert'
  if (hovered) return 'music'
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
/** True while the alert on screen is the water reminder (it stays until clicked). */
let alertWater = false
/** An alert with this time stays until it is clicked. */
const STICKY = Number.POSITIVE_INFINITY
/** Alerts that came while another one showed; each gets its full time after it. */
const alertQueue: Array<[string, string, number, KinOpen | null, boolean]> = []
function showAlert(title: string, sub: string, ms = 5000, open: KinOpen | null = null, water = false): void {
  if (alertUntil > Date.now()) {
    alertQueue.push([title, sub, ms, open, water])
    return
  }
  document.getElementById('alert-title')!.textContent = title
  document.getElementById('alert-sub')!.textContent = sub
  alertOpen = open
  alertWater = water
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
  alertWater = false
  const next = alertQueue.shift()
  if (next) showAlert(...next)
  else apply()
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
  f.setThinking(next?.kind === 'working')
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
  if (current === 'card') return
  if (current === 'alert') {
    // A click on a Kin alert shows it in Kin (reminders, or the meeting's link).
    if (alertOpen) void invoke('kin_open', { what: alertOpen.what, key: alertOpen.key ?? null })
    // The water reminder: a click means "done"; the next interval starts now.
    if (alertWater) {
      waterShowing = false
      waterActiveMs = 0
      f.happy()
    }
    alertUntil = 0
    clearTimeout(alertTimer)
    nextAlert()
    return
  }
  f.wink()
  cardOpen = true
  alertUntil = 0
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
// The alert stays until clicked; the click starts the next N minutes. Away resets the count.
// The interval comes from the tray (Rust keeps it); 0 is off.
const WATER_AWAY_S = 5 * 60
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
  showAlert(`💧 ${waterLine}`, pickOther(WATER_SUBS, ''), STICKY, null, true)
}

/** Called with each activity report (every 2 s while the notch shows). */
function waterTick(idle: number, locked: boolean): void {
  const now = Date.now()
  const step = waterLastTick ? Math.min(now - waterLastTick, 10_000) : 0
  waterLastTick = now
  if (waterMinutes <= 0 || waterShowing) return
  if (locked || idle >= WATER_AWAY_S) {
    // Away: start the count again when the user is back.
    waterActiveMs = 0
    return
  }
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
void listen<{ event: string; data: string }>('kin', (e) => {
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
  }
})
// Kin closed: its agent line goes too.
void listen<boolean>('kin-link', (e) => {
  if (!e.payload && agent) {
    window.clearTimeout(doneTimer)
    setAgent(null)
  }
})

// Test triggers from the tray's Test menu (used until Kin and music are wired in).
void listen<string>('debug', (e) => {
  switch (e.payload) {
    case 'alert':
      showAlert('Standup in 5 min', 'Calendar · 11:30')
      break
    case 'water':
      showWater()
      break
    case 'agent-working':
      setAgent({ text: 'Kin is working', kind: 'working' })
      break
    case 'agent-waiting':
      setAgent({ text: 'Kin is waiting for you', kind: 'waiting' })
      break
    case 'agent-done':
      setAgent({ text: 'Kin finished', kind: 'done' })
      break
    case 'agent-clear':
      setAgent(null)
      break
    case 'card':
      cardOpen = !cardOpen
      apply()
      break
    case 'eyes-blink':
      f.blink()
      break
    case 'eyes-wink':
      f.wink()
      break
    case 'eyes-surprised':
      f.surprise()
      break
    case 'eyes-happy':
      f.happy()
      break
    case 'eyes-shy':
      f.shy()
      break
    case 'eyes-glance':
      f.glance(1, 0.15)
      break
    case 'eyes-look-around':
      f.lookAround(10000)
      break
    case 'eyes-thinking':
      f.setThinking(!f.isThinking())
      break
    case 'agent-word':
      if (agent?.kind === 'working') {
        window.clearTimeout(wordTimer)
        nextWord()
      }
      break
    case 'eyes-bob':
      f.setBob(!f.isBobbing())
      break
    case 'eyes-sleepy':
      f.setMood('sleepy', 10000)
      break
    case 'eyes-asleep':
      f.setMood('asleep', 10000)
      break
    case 'eyes-wake':
      f.wake(15000)
      break
    default:
      // Was above 'eyes-bob' with no break, so every work test also toggled the bob.
      if (e.payload.startsWith('work-')) f.workOnce(e.payload.slice(5) as WorkMove)
  }
})

// The window starts asleep and wakes with a stretch each time it is shown.
void listen('shown', () => window.setTimeout(() => f.wake(), 350))

render()
void invoke('set_hit_rect', pillRect(rest, W))
// Ask Rust to show the window once the first frame is drawn.
requestAnimationFrame(() => requestAnimationFrame(() => void invoke('ready')))
