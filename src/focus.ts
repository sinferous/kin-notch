// Focus timer: 25 min focus, then a 5 min break (Pomodoro). Pure timing, no DOM.
// The time left comes from the end time, not from counted ticks, so a sleeping PC or a late
// timer never drifts it. One timer runs only while a block runs, once a second.

export type Phase = 'off' | 'focus' | 'break'

export const FOCUS_MS = 25 * 60_000
export const BREAK_MS = 5 * 60_000

export class Focus {
  phase: Phase = 'off'
  private end = 0
  private timer = 0

  /** onTick: the time left changed (or the phase did). onEnd: a block ran out. */
  constructor(
    private readonly onTick: () => void,
    private readonly onEnd: (ended: 'focus' | 'break') => void,
    private readonly lengths = { focus: FOCUS_MS, break: BREAK_MS },
  ) {}

  start(phase: 'focus' | 'break'): void {
    this.phase = phase
    this.end = Date.now() + this.lengths[phase]
    this.schedule()
    this.onTick()
  }

  stop(): void {
    this.phase = 'off'
    window.clearTimeout(this.timer)
    this.onTick()
  }

  leftMs(): number {
    return this.phase === 'off' ? 0 : Math.max(0, this.end - Date.now())
  }

  /** Time left as m:ss, rounded up so the last second shows 0:01, not 0:00. */
  label(): string {
    const s = Math.ceil(this.leftMs() / 1000)
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
  }

  /** Next tick on the next whole second of the time left. */
  private schedule(): void {
    window.clearTimeout(this.timer)
    const ms = this.leftMs() % 1000 || 1000
    this.timer = window.setTimeout(() => this.tick(), ms + 5)
  }

  private tick(): void {
    if (this.phase === 'off') return
    if (this.leftMs() <= 0) {
      const ended = this.phase
      this.phase = 'off'
      this.onTick()
      this.onEnd(ended)
      return
    }
    this.onTick()
    this.schedule()
  }
}
