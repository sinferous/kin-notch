// A damped spring for one number. Integrated in small fixed sub-steps so it behaves the same
// at 60, 144 or 240 Hz.
export class Spring {
  value: number
  target: number
  velocity = 0

  constructor(
    value: number,
    public stiffness = 420,
    public damping = 32,
    /** Settles (snaps and stops) once the offset is below eps and the speed below eps × 10
     *  per second: by then the rest of the motion is too small to see, and frames cost CPU. */
    public eps = 0.01,
  ) {
    this.value = value
    this.target = value
  }

  /** Advance by dt seconds. Returns true while still moving. */
  step(dt: number): boolean {
    const steps = Math.max(1, Math.ceil(dt * 240))
    const h = dt / steps
    for (let i = 0; i < steps; i++) {
      const accel = this.stiffness * (this.target - this.value) - this.damping * this.velocity
      this.velocity += accel * h
      this.value += this.velocity * h
    }
    if (Math.abs(this.target - this.value) < this.eps && Math.abs(this.velocity) < this.eps * 10) {
      this.value = this.target
      this.velocity = 0
      return false
    }
    return true
  }
}
