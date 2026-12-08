// Music in the pill: now playing, cover, progress and the three buttons, fed by Rust's `media`
// events (Windows media sessions). CPU: nothing animates on its own. The progress bar moves
// once a second and only while the music pill is open; the eyes bob only while music plays,
// for a few seconds when a track starts or resumes, and while the music pill is open.
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import type { Eyes } from './eyes'

interface Media {
  has_session: boolean
  title: string
  artist: string
  playing: boolean
  position_ms: number
  duration_ms: number
  updated_ms: number
  cover: string | null
}

const PLAY = 'M7 4.5v15l12.5-7.5z'
const PAUSE = 'M6.5 4.5h4v15h-4zM13.5 4.5h4v15h-4z'
const BOB_BURST_MS = 4000

const $ = (id: string) => document.getElementById(id) as HTMLElement

export class Music {
  private m: Media | null = null
  private key = ''
  private open = false
  private barTimer = 0
  private burstUntil = 0
  private burstTimer = 0

  private readonly titles = [$('music-title'), $('card-title')]
  private readonly artists = [$('music-artist'), $('card-artist')]
  private readonly covers = [$('music-cover'), $('card-cover')]
  private readonly bar = $('music-progress')
  private readonly controls = $('music-controls')
  private readonly ppPath = this.controls.querySelector('.pp path') as SVGPathElement

  constructor(private readonly eyes: Eyes) {
    this.controls.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest<HTMLElement>('.ctl')
      const cmd = btn?.dataset.cmd
      if (!cmd || !this.m?.has_session) return
      // Show the new state at once; the next `media` event confirms it.
      if (cmd === 'toggle') this.setPlayIcon(!this.m.playing)
      void invoke('media_cmd', { cmd })
    })
    void listen<Media>('media', (e) => this.onMedia(e.payload)).then(() => invoke('media_refresh'))
  }

  /** The music pill opened or closed. */
  setOpen(open: boolean): void {
    this.open = open
    window.clearInterval(this.barTimer)
    this.barTimer = 0
    this.drawBar()
    if (open && this.m?.playing) this.barTimer = window.setInterval(() => this.drawBar(), 1000)
    this.bob()
  }

  private onMedia(m: Media): void {
    const key = m.has_session ? `${m.title}\u0001${m.artist}` : ''
    const newTrack = key !== this.key
    // The first event at start-up is not a track starting: no bob for music already playing.
    const first = this.m === null
    const resumed = m.playing && !this.m?.playing
    this.key = key
    if (newTrack) {
      const title = m.has_session ? m.title || 'Unknown title' : 'Nothing playing'
      const artist = m.has_session ? m.artist : 'Play something and it shows here'
      for (const el of this.titles) el.textContent = title
      for (const el of this.artists) el.textContent = artist
    }
    if (m.cover || newTrack) {
      const bg = m.cover ? `url("${m.cover}")` : ''
      for (const el of this.covers) el.style.backgroundImage = bg
    }
    this.controls.classList.toggle('idle', !m.has_session)
    this.setPlayIcon(m.playing)
    this.m = m
    if (m.playing && !first && (newTrack || resumed)) {
      this.burstUntil = performance.now() + BOB_BURST_MS
      window.clearTimeout(this.burstTimer)
      this.burstTimer = window.setTimeout(() => this.bob(), BOB_BURST_MS + 20)
    }
    this.setOpen(this.open) // restarts or stops the bar timer for the new play state
  }

  /** Changes the icon only when it differs: any DOM write repaints the pill layer. */
  private setPlayIcon(playing: boolean): void {
    const d = playing ? PAUSE : PLAY
    if (this.ppPath.getAttribute('d') !== d) this.ppPath.setAttribute('d', d)
  }

  /** Only while the music pill is open, so closed-pill events never repaint it. */
  private drawBar(): void {
    if (!this.open) return
    const m = this.m
    let k = 0
    if (m && m.duration_ms > 0) {
      const pos = m.position_ms + (m.playing && m.updated_ms > 0 ? Date.now() - m.updated_ms : 0)
      k = Math.max(0, Math.min(1, pos / m.duration_ms))
    }
    const t = `scaleX(${k.toFixed(4)})`
    if (this.bar.style.transform !== t) this.bar.style.transform = t
  }

  private bob(): void {
    const on = !!this.m?.playing && (this.open || performance.now() < this.burstUntil)
    if (on !== this.eyes.isBobbing()) this.eyes.setBob(on)
  }
}
