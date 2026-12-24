// Pill size per state and where the eyes sit. All in CSS pixels, relative to the window.
// The window is fixed at 460 x 240 (tauri.conf.json); the largest state must fit inside.

export type State = 'rest' | 'music' | 'alert' | 'agent' | 'focus' | 'card' | 'voice'

export interface Shape {
  w: number
  h: number
  r: number
  /** Eyes centre x, centre y, scale. */
  ex: number
  ey: number
  es: number
  /** Content box left offset inside the pill, and right padding. */
  padL: number
  padR: number
}

export const SHAPES: Record<State, Shape> = {
  rest: { w: 150, h: 34, r: 17, ex: 75, ey: 17, es: 1, padL: 0, padR: 0 },
  music: { w: 372, h: 72, r: 36, ex: 30, ey: 36, es: 0.85, padL: 62, padR: 20 },
  alert: { w: 384, h: 74, r: 37, ex: 30, ey: 37, es: 0.85, padL: 62, padR: 20 },
  agent: { w: 300, h: 44, r: 22, ex: 28, ey: 22, es: 0.75, padL: 56, padR: 18 },
  // Focus timer: the resting eyes, a little to the left, and the time left on the right.
  focus: { w: 156, h: 34, r: 17, ex: 46, ey: 17, es: 1, padL: 74, padR: 18 },
  // Talking to Kin: the size follows the words (src/voice.ts).
  voice: { w: 240, h: 44, r: 22, ex: 32, ey: 22, es: 0.9, padL: 64, padR: 22 },
  card: { w: 420, h: 214, r: 34, ex: 210, ey: 20, es: 0.8, padL: 20, padR: 20 },
}

/** Pill rectangle in window coordinates (the pill hangs from the top centre). */
export function pillRect(s: Shape, winW: number): { x: number; y: number; w: number; h: number } {
  return { x: (winW - s.w) / 2, y: 0, w: s.w, h: s.h }
}
