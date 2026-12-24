// The two eyes: where they look, how open they are, and their moods.
// Motion is springs (rendered by the main loop) plus opacity swaps between pre-drawn shapes.
// CPU: every animated frame costs about the same, whatever moves. So the gaze moves like real
// eyes, in quick saccades to a coarse grid (at most every 0.6 s), not a continuous drift,
// and looping effects are single puffs on timers, so nothing animates for long when idle.
import { Spring } from './spring'

type Mood = 'awake' | 'sleepy' | 'asleep'

/** Moves the eyes make while Kin works, picked at random (never the same twice in a row). */
export const WORK_MOVES = ['ponder', 'read', 'focus', 'roll', 'idea', 'stir', 'scan', 'mull', 'peek'] as const
export type WorkMove = (typeof WORK_MOVES)[number]

interface Look {
  dx: number
  dy: number
}

const LOOK_X_PX = 3.4
const LOOK_Y_PX = 2.8
const OPEN: Record<Mood, number> = { awake: 1, sleepy: 0.42, asleep: 0.1 }
/** Input idle seconds before each mood. */
const SLEEPY_AFTER = 10 * 60
const ASLEEP_AFTER = 30 * 60
const ASLEEP_AFTER_LATE = 2 * 60
const BORED_AFTER = 20
/** Gaze targets snap to this grid (of -1..1): about 0.85 px steps. */
const GRID = 0.25
/** Least time between cursor-driven saccades. */
const SACCADE_MS = 600
const ZZZ_EVERY = 10000

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v))
const rand = (lo: number, hi: number) => lo + Math.random() * (hi - lo)

export class Eyes {
  private readonly inner: HTMLElement
  private readonly eyes: HTMLElement[]
  private readonly caps: HTMLElement[]

  // Critically damped and quick: a saccade settles in about 90 ms.
  private readonly lookX = new Spring(0, 2600, 102, 0.04)
  private readonly lookY = new Spring(0, 2600, 102, 0.04)
  private readonly open = [new Spring(OPEN.asleep, 1400, 66, 0.02), new Spring(OPEN.asleep, 1400, 66, 0.02)]
  private readonly pop = new Spring(1, 520, 14, 0.005)
  // Music bob strength (0..1). Fades in and out so stopping mid-bounce never jumps.
  private readonly bobAmp = new Spring(0, 200, 28, 0.01)
  private bobbing = false
  /** A short bob while working ("stir"); separate from the music bob. */
  private stirring = false
  private readonly zzz: HTMLElement

  private mood: Mood = 'asleep'
  private cursor: Look = { dx: 0, dy: 0 }
  private glanceAt: (Look & { until: number }) | null = null
  private working = false
  private workLook: Look | null = null
  private workMove: WorkMove | null = null
  private workTimers: number[] = []
  /** The user talks to Kin: wide eyes, straight at them. */
  private listening = false
  private lastNod = 0
  private bored = false
  private boredLook: Look | null = null
  private boredTimer = 0
  private blinkTimer = 0
  private happyTimer = 0
  private shyTimer = 0
  private lastSaccade = 0
  private saccadeTimer = 0
  private zzzTimer = 0
  private locked = false
  /** Debug moods hold this long against real idle data. */
  private holdUntil = 0

  constructor(
    private readonly root: HTMLElement,
    private readonly kick: () => void,
  ) {
    this.inner = root.querySelector('.eyes-in') as HTMLElement
    this.eyes = [...root.querySelectorAll<HTMLElement>('.eye')]
    this.caps = [...root.querySelectorAll<HTMLElement>('.cap')]
    this.zzz = root.querySelector('.zzz') as HTMLElement
    this.zzz.addEventListener('animationend', () => this.zzz.classList.remove('puff'))
    root.classList.add('asleep')
  }

  springs(): Spring[] {
    return [this.lookX, this.lookY, ...this.open, this.pop, this.bobAmp]
  }

  /** True while the eyes animate without a spring (the bob), so the loop keeps running. */
  busy(): boolean {
    return this.bobbing || this.stirring
  }

  private lastEye = ['', '']
  private lastCaps = ['', '']

  /** Forget the written styles, so the next render() writes them all again. */
  repaint(): void {
    this.lastEye = ['', '']
    this.lastCaps = ['', '']
  }

  /** Writes styles only when the rounded values change, so tiny spring tails cost no frames. */
  render(): void {
    const tx = (this.lookX.value * LOOK_X_PX).toFixed(1)
    const ty = (this.lookY.value * LOOK_Y_PX).toFixed(1)
    const s = this.pop.value.toFixed(3)
    const amp = this.bobAmp.value
    const now = performance.now() / 1000
    for (let i = 0; i < 2; i++) {
      // Bob: 2.5 px up and back every 0.5 s, the second eye 80 ms behind the first.
      const bob = amp > 0.001 ? -2.5 * amp * (0.5 - 0.5 * Math.cos((2 * Math.PI * (now - i * 0.08)) / 0.5)) : 0
      const y = bob ? (Number(ty) + bob).toFixed(1) : ty
      const eye = `translate(${tx}px, ${y}px) scale(${s})`
      if (eye !== this.lastEye[i]) {
        this.eyes[i].style.transform = eye
        this.lastEye[i] = eye
      }
      const cap = `scaleY(${Math.max(0.06, this.open[i].value).toFixed(3)})`
      if (cap !== this.lastCaps[i]) {
        this.caps[i].style.transform = cap
        this.lastCaps[i] = cap
      }
    }
  }

  // ---------- looking ----------

  /** Cursor relative to the eyes' centre, in CSS pixels. */
  setCursor(vx: number, vy: number): void {
    const d = Math.hypot(vx, vy) || 1
    const k = Math.min(1, d / 240)
    this.cursor = { dx: (vx / d) * k, dy: (vy / d) * k }
    const now = performance.now()
    if (now >= this.holdUntil) this.setBored(false)
    // Rate-limit saccades; a trailing one lands on the final position.
    if (this.saccadeTimer) return
    const wait = this.lastSaccade + SACCADE_MS - now
    if (wait > 0) {
      this.saccadeTimer = window.setTimeout(() => {
        this.saccadeTimer = 0
        this.aim()
      }, wait)
    } else this.aim()
  }

  glance(dx: number, dy: number, ms = 1400): void {
    this.glanceAt = { dx, dy, until: performance.now() + ms }
    this.aim()
    window.setTimeout(() => this.aim(), ms + 10)
  }

  /** Kin is working: every 2-4 s the eyes make one random move. Between moves nothing animates. */
  setThinking(on: boolean): void {
    if (on === this.working) return
    this.working = on
    this.endMove()
    if (on) this.later(rand(300, 900), () => this.nextMove())
    else this.aim()
  }
  isThinking(): boolean {
    return this.working
  }

  /** One move now (tests); a working run carries on from it. */
  workOnce(move: WorkMove): void {
    this.endMove()
    const ms = this.playMove(move)
    this.later(ms + 600, () => {
      this.workLook = null
      this.aim()
      if (this.working) this.later(rand(400, 900), () => this.nextMove())
    })
  }

  private later(ms: number, fn: () => void): void {
    this.workTimers.push(window.setTimeout(fn, ms))
  }

  /** Stops the current move and puts the eyes back (open, scale, stir). */
  private endMove(): void {
    for (const t of this.workTimers) window.clearTimeout(t)
    this.workTimers = []
    this.workLook = null
    if (this.stirring) {
      this.stirring = false
      this.bobAmp.target = this.bobbing ? 1 : 0
    }
    for (const o of this.open) o.target = OPEN[this.mood]
    this.pop.target = this.restPop()
    this.kick()
  }

  private nextMove(): void {
    if (!this.working) return
    // Sleepy eyes only ponder; asleep ones look straight (aim) whatever the move.
    let move: WorkMove = 'ponder'
    if (this.mood === 'awake') {
      const choices = WORK_MOVES.filter((m) => m !== this.workMove)
      move = choices[Math.floor(Math.random() * choices.length)]
    }
    const ms = this.playMove(move)
    this.later(ms + rand(2000, 4000), () => {
      // Settle back to the cursor between moves.
      this.workLook = null
      this.aim()
      this.later(rand(400, 900), () => this.nextMove())
    })
  }

  /** Plays one move; returns how long it lasts in ms. */
  private playMove(move: WorkMove): number {
    this.workMove = move
    const look = (dx: number, dy: number) => {
      this.workLook = { dx, dy }
      this.aim()
    }
    const side = Math.random() < 0.5 ? -1 : 1
    switch (move) {
      case 'ponder':
        // Look up to one side, then the other.
        look(0.8 * side, -0.35)
        this.later(1400, () => look(-0.8 * side, -0.35))
        return 2800
      case 'read': {
        // Quick saccades left to right along a line, twice.
        const xs = [-0.75, -0.25, 0.25, 0.75]
        let t = 0
        for (const row of [0.2, 0.45]) {
          for (const x of xs) {
            this.later(t, () => look(x * side, row))
            t += 240
          }
          t += 120
        }
        return t
      }
      case 'focus':
        // Squint and look down at the work.
        look(0.25 * side, 0.6)
        for (const o of this.open) o.target = 0.5
        this.kick()
        this.later(1800, () => {
          for (const o of this.open) o.target = OPEN[this.mood]
          this.kick()
        })
        return 2000
      case 'roll': {
        // The eyes go round once.
        const ring: [number, number][] = [
          [0, -0.8],
          [0.75, -0.4],
          [0.8, 0.3],
          [0, 0.7],
          [-0.8, 0.3],
          [-0.75, -0.4],
          [0, -0.8],
        ]
        ring.forEach(([x, y], i) => this.later(i * 140, () => look(x * side, y)))
        return ring.length * 140 + 300
      }
      case 'idea':
        // A small pop and a blink, looking up.
        look(0.2 * side, -0.7)
        this.pop.target = 1.16
        this.kick()
        this.later(200, () => {
          this.pop.target = this.restPop()
          this.kick()
          this.blink()
        })
        return 1200
      case 'stir':
        // A short bob, as if stirring the brew.
        this.stirring = true
        this.bobAmp.target = 1
        look(0, 0.3)
        this.later(1500, () => {
          this.stirring = false
          this.bobAmp.target = this.bobbing ? 1 : 0
          this.kick()
        })
        return 1700
      case 'scan': {
        // A slow sweep across the work, side to side and back.
        const xs = [-0.85, -0.4, 0, 0.4, 0.85, 0.4, 0]
        xs.forEach((x, i) => this.later(i * 420, () => look(x * side, 0.15)))
        return xs.length * 420 + 200
      }
      case 'mull':
        // Look up and away, half-close, then two slow blinks: thinking it over.
        look(-0.55 * side, -0.6)
        for (const o of this.open) o.target = 0.7
        this.kick()
        this.later(700, () => this.blink())
        this.later(1300, () => this.blink())
        this.later(1900, () => {
          for (const o of this.open) o.target = OPEN[this.mood]
          this.kick()
        })
        return 2100
      case 'peek':
        // Down at the work, a quick look up, then back down.
        look(0.1 * side, 0.75)
        this.later(900, () => look(0.3 * side, -0.45))
        this.later(1350, () => look(0, 0.7))
        return 2000
    }
  }

  /** Bored look-around. holdMs keeps it going against idle data and cursor moves (tests). */
  lookAround(holdMs = 0): void {
    if (holdMs) this.holdUntil = performance.now() + holdMs
    this.setBored(true)
  }

  private setBored(on: boolean): void {
    if (on === this.bored) return
    this.bored = on
    window.clearTimeout(this.boredTimer)
    if (on) this.nextBoredLook()
    else {
      this.boredLook = null
      this.aim()
    }
  }

  private nextBoredLook(): void {
    if (!this.bored) return
    this.boredLook = { dx: rand(-1, 1), dy: rand(-0.6, 0.5) }
    this.aim()
    this.boredTimer = window.setTimeout(() => this.nextBoredLook(), rand(2500, 5000))
  }

  /** Pick the look target: glance > working move > bored > cursor. Asleep looks straight. */
  private aim(): void {
    const now = performance.now()
    if (this.glanceAt && this.glanceAt.until <= now) this.glanceAt = null
    let t: Look = this.cursor
    if (this.mood === 'asleep') t = { dx: 0, dy: 0.2 }
    else if (this.glanceAt) t = this.glanceAt
    else if (this.listening) t = { dx: 0, dy: 0 }
    else if (this.workLook) t = this.workLook
    else if (this.boredLook) t = this.boredLook
    let x = clamp(t.dx, -1, 1)
    let y = clamp(t.dy, -1, 1)
    if (this.mood === 'sleepy') {
      x *= 0.5
      y = clamp(y * 0.5 + 0.3, -1, 1)
    }
    x = Math.round(x / GRID) * GRID
    y = Math.round(y / GRID) * GRID
    if (x === this.lookX.target && y === this.lookY.target) return
    this.lookX.target = x
    this.lookY.target = y
    this.lastSaccade = now
    this.kick()
  }

  // ---------- listening ----------

  private restPop(): number {
    return this.listening ? 1.14 : 1
  }

  /** While the user talks to Kin the eyes are awake, a little bigger, and stay on the user. */
  setListening(on: boolean): void {
    if (on === this.listening) return
    this.listening = on
    if (on && this.mood !== 'awake') this.wake()
    this.pop.target = this.restPop()
    this.aim()
    this.kick()
  }

  /** A small nod as words come in, at most every 1.6 s. */
  nod(): void {
    const now = performance.now()
    if (!this.listening || now - this.lastNod < 1600) return
    this.lastNod = now
    this.glance(0, 0.6, 180)
  }

  // ---------- one-shot expressions ----------

  blink(both = true): void {
    if (this.mood === 'asleep' || this.root.classList.contains('happy')) return
    const which = both ? [0, 1] : [1]
    for (const i of which) this.open[i].target = 0.06
    this.kick()
    window.setTimeout(() => {
      for (const i of which) this.open[i].target = OPEN[this.mood]
      this.kick()
    }, 85)
  }

  wink(): void {
    if (this.mood === 'asleep') return
    const right = this.eyes[1]
    right.classList.add('wink')
    window.setTimeout(() => right.classList.remove('wink'), 380)
  }

  surprise(): void {
    if (this.mood !== 'awake') this.wake()
    this.pop.target = 1.32
    for (const o of this.open) o.target = 1
    this.kick()
    window.setTimeout(() => {
      this.pop.target = this.restPop()
      this.kick()
    }, 220)
  }

  happy(ms = 1800): void {
    if (this.mood === 'asleep') this.wake()
    window.clearTimeout(this.happyTimer)
    this.root.classList.add('happy')
    this.pop.target = 1.08
    this.kick()
    this.happyTimer = window.setTimeout(() => {
      this.root.classList.remove('happy')
      this.pop.target = this.restPop()
      this.kick()
    }, ms)
  }

  /** Shy: pink cheeks fade in and the eyes look down and away, then it all fades back. */
  shy(ms = 2200): void {
    if (this.mood === 'asleep') this.wake()
    window.clearTimeout(this.shyTimer)
    this.root.classList.add('shy')
    this.glance(-0.5, 0.75, ms)
    this.shyTimer = window.setTimeout(() => this.root.classList.remove('shy'), ms)
  }

  /** Music bob, drawn in render() with the gaze: a CSS animation would add compositor layers
   *  (about 7 MB more RAM, measured). */
  setBob(on: boolean): void {
    this.bobbing = on && this.mood !== 'asleep'
    this.bobAmp.target = this.bobbing || this.stirring ? 1 : 0
    this.inner.classList.toggle('bob', this.bobbing) // a marker for tests; no styles use it
    this.kick()
  }
  isBobbing(): boolean {
    return this.bobbing
  }

  // ---------- moods ----------

  /** Wake-up stretch: open from closed with a little overshoot. holdMs: see setMood. */
  wake(holdMs = 0): void {
    this.setMood('awake', holdMs)
    this.pop.value = 0.9
    this.pop.target = 1.12
    for (const o of this.open) {
      o.stiffness = 260
      o.damping = 12
      o.target = 1
    }
    this.kick()
    window.setTimeout(() => {
      this.pop.target = this.restPop()
      for (const o of this.open) {
        o.stiffness = 1400
        o.damping = 66
      }
      this.kick()
    }, 260)
  }

  setMood(mood: Mood, holdMs = 0): void {
    if (holdMs) this.holdUntil = performance.now() + holdMs
    const was = this.mood
    this.mood = mood
    this.root.classList.toggle('asleep', mood === 'asleep')
    window.clearTimeout(this.zzzTimer)
    if (mood === 'asleep') {
      this.setBob(false)
      this.setBored(false)
      this.zzzTimer = window.setTimeout(() => this.puffZzz(), 900)
    } else this.zzz.classList.remove('puff')
    for (const o of this.open) o.target = OPEN[mood]
    if (was !== mood) this.scheduleBlink()
    this.aim()
    this.kick()
  }

  /** One "z" floats up every few seconds while asleep; none while locked (no one sees it). */
  private puffZzz(): void {
    if (this.mood !== 'asleep') return
    if (!this.locked) {
      this.zzz.classList.remove('puff')
      void this.zzz.offsetWidth
      this.zzz.classList.add('puff')
    }
    this.zzzTimer = window.setTimeout(() => this.puffZzz(), ZZZ_EVERY)
  }

  /** Every 2 s from Rust: input idle seconds and lock state. */
  activity(idle: number, locked: boolean): void {
    this.locked = locked
    if (performance.now() < this.holdUntil) return
    const hour = new Date().getHours()
    const late = hour < 5
    let next: Mood = 'awake'
    if (locked || idle >= ASLEEP_AFTER || (late && idle >= ASLEEP_AFTER_LATE)) next = 'asleep'
    else if (idle >= SLEEPY_AFTER) next = 'sleepy'
    if (next !== this.mood) {
      if (next === 'awake') this.wake()
      else this.setMood(next)
    }
    // Only awake eyes look around when bored; sleepy ones just droop.
    this.setBored(next === 'awake' && idle >= BORED_AFTER)
  }

  private scheduleBlink(): void {
    window.clearTimeout(this.blinkTimer)
    if (this.mood === 'asleep') return
    const wait = this.mood === 'sleepy' ? rand(7000, 11000) : rand(5000, 7000)
    this.blinkTimer = window.setTimeout(() => {
      this.blink()
      if (Math.random() < 0.15) window.setTimeout(() => this.blink(), 220)
      this.scheduleBlink()
    }, wait)
  }
}
