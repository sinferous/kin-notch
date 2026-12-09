// The small "Custom…" window for the water reminder: one minutes box, Save and Cancel.
import { invoke } from '@tauri-apps/api/core'

const form = document.getElementById('form') as HTMLFormElement
const input = document.getElementById('minutes') as HTMLInputElement
const err = document.getElementById('err')!

void invoke<number>('water_get').then((m) => {
  input.value = String(m > 0 ? m : 30)
  input.select()
})
input.focus()

form.addEventListener('submit', (e) => {
  e.preventDefault()
  const m = Math.round(Number(input.value))
  if (!Number.isFinite(m) || m < 1 || m > 240) {
    err.textContent = 'Enter a number from 1 to 240.'
    return
  }
  void invoke('water_set', { minutes: m })
})

document.getElementById('cancel')!.addEventListener('click', () => void invoke('water_close'))
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') void invoke('water_close')
})
