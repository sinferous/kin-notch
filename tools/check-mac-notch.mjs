// Checks an installed Kin Notch on a clean Mac (the GitHub build machine) with a stand-in for Kin:
// it writes the feed file, waits for the notch, and sends an agent line and the voice states.
// Never run it on the Mac of a person: it replaces the feed file of the real Kin.
// Usage: node tools/check-mac-notch.mjs <folder for the pictures>
import { execFileSync } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'

const out = process.argv[2] ?? 'mac-check'
const folder = join(homedir(), 'Library', 'Application Support', 'Kin')
const file = join(folder, 'notch-feed.json')
const WORD = 'stand-in'
mkdirSync(out, { recursive: true })
mkdirSync(folder, { recursive: true })

let notch = null
const server = createServer((req, res) => {
  if (req.url !== '/events' || req.headers.authorization !== `Bearer ${WORD}`) {
    res.writeHead(401).end()
    return
  }
  res.writeHead(200, { 'Content-Type': 'text/event-stream' })
  res.write(': hello\n\n')
  notch = res
})
await new Promise((done) => server.listen(0, '127.0.0.1', done))
writeFileSync(file, JSON.stringify({ port: server.address().port, token: WORD }))

const send = (event, data) => notch.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
const picture = (name) => {
  try {
    execFileSync('screencapture', ['-x', join(out, `${name}.png`)], { timeout: 20_000 })
  } catch (error) {
    console.log(`INFO  no picture ${name}: ${error.message}`)
  }
}

let bad = false
for (let i = 0; i < 30 && !notch; i++) {
  await wait(1000)
}
if (notch) {
  console.log('OK    the notch reads the feed of Kin')
  const text = 'Make the headline shorter and move the date below it'
  picture('1-idle')
  for (const [name, data] of [
    ['2-listening', { phase: 'listening', chat: 'Site', text }],
    ['3-countdown', { phase: 'countdown', chat: 'Site', text, ms: 3000 }],
    ['4-sent', { phase: 'sent', chat: 'Site', text }]
  ]) {
    send('voice', data)
    await wait(1200)
    picture(name)
  }
  send('voice', { phase: 'idle', chat: '', text: '' })
  await wait(2000)
  picture('5-after')
} else {
  console.log('ERROR the notch did not read the feed in 30 s')
  bad = true
}
try {
  execFileSync('pgrep', ['-f', '^/Applications/Kin Notch.app/Contents/MacOS/'])
  console.log('OK    the notch still runs')
} catch {
  console.log('ERROR the notch does not run')
  bad = true
}
rmSync(file, { force: true })
process.exit(bad ? 1 : 0)
