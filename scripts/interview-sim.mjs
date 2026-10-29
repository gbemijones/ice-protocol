// Interview simulator for the manual switch. Plays a scripted interview through
// the speakers (so the mic hears both voices, like a laptop without headphones),
// presses the switch the instant each speaker finishes (worst case), then checks
// every answer and transcript label. Runs in phone mode: a phone client connects,
// "Go live on phone" hides the overlay for the whole call (as before a real screen
// share), and the phone's "Show on desktop" switch brings it back at the end.
//
//   npm run build && npm run sim
//
// Plays audio out loud. Needs Screen & System Audio Recording for whatever runs it.

import { spawn, execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const PORT = 9334
const INTERVIEWER = 'Samantha'
const CANDIDATE = 'Daniel'
const CV = 'Ada Test. Product Manager, Paystack (2021-2024): led checkout redesign that lifted conversion 12%. Managed team of 5 engineers. Analyst, Flutterwave (2018-2021): built fraud dashboards in SQL and Python.'
const SCRIPT = [
  ['Tell me about a time you led a difficult project.',
   'Sure. At Paystack I led the checkout redesign. We had five engineers and a tight deadline, and conversion went up twelve percent.'],
  ['What would you do differently if you ran it again?',
   'I would bring the risk team in much earlier, because their review slowed us down right at the end.'],
  ['Why do you want to leave your current role?',
   'Honestly I want more ownership. I have been on one flow for a long time and I am ready for a whole product.'],
  ['How do you handle disagreements with engineers?',
   'I start with the data and the user problem, then I let the engineers shape the solution with me.'],
]

const sleep = ms => new Promise(r => setTimeout(r, ms))
const words = s => new Set(s.toLowerCase().match(/[a-z0-9']+/g) ?? [])
const overlap = (a, b) => { const A = words(a), B = words(b); let n = 0; for (const w of A) if (B.has(w)) n++; return A.size ? n / A.size : 0 }

// ---- app + CDP --------------------------------------------------------------
const profile = mkdtempSync(join(tmpdir(), 'ice-sim-'))
const app = spawn('./node_modules/.bin/electron', ['.', `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`], { stdio: 'ignore' })
let ws, seq = 0
const pending = new Map()
async function connect() {
  for (let i = 0; i < 30; i++) {
    try {
      const page = (await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()).find(t => t.type === 'page')
      if (page) {
        ws = new WebSocket(page.webSocketDebuggerUrl)
        ws.onmessage = e => { const m = JSON.parse(e.data); pending.get(m.id)?.(m.result); pending.delete(m.id) }
        await new Promise(r => (ws.onopen = r))
        return
      }
    } catch { /* not up yet */ }
    await sleep(500)
  }
  throw new Error('App did not start')
}
const js = expr => new Promise(r => {
  const id = ++seq
  pending.set(id, res => r(res?.result?.value))
  ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression: expr, awaitPromise: true, returnByValue: true, userGesture: true } }))
})
const click = text => js(`[...document.querySelectorAll('button')].find(b => b.textContent.includes(${JSON.stringify(text)}))?.click() ?? 'missing'`)
const say = (voice, text) => execFileSync('say', ['-v', voice, text])
// macOS's own list of on-screen windows (the page's visibilityState always says "visible"
// with backgroundThrottling off). The menu-bar ❄ is layer 25; the overlay is the tall one.
const overlayOnScreen = () => JSON.parse(execFileSync('osascript', ['-l', 'JavaScript', '-e',
  'ObjC.import("CoreGraphics"); JSON.stringify(ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo($.kCGWindowListOptionOnScreenOnly, 0))).some(w => w.kCGWindowOwnerName === "Electron" && w.kCGWindowLayer !== 25 && w.kCGWindowBounds.Height > 100))',
]).toString())

process.on('exit', () => app.kill())
// Electron writes to its profile while quitting: wait for it before removing the profile.
async function finish(code) {
  if (app.exitCode === null) await new Promise(r => { app.once('exit', r); app.kill() })
  rmSync(profile, { recursive: true, force: true })
  process.exit(code)
}

// ---- run --------------------------------------------------------------------
await connect()
await js(`localStorage.setItem('ice:settings', JSON.stringify({ cv: ${JSON.stringify(CV)}, cvName: 'sim-cv.txt', links: [], mode: 'manual', model: 'claude-haiku-5-5', save: false, language: 'en' })); location.reload()`)
await sleep(2500)
// Phone connects (the overlay stays put), then "Go live on phone" hides it before listening
// starts: capture must still start with the overlay hidden.
const phoneUrl = (await js(`window.ice.companion().then(c => c.url)`))
const phone = { text: '', res: await fetch(`${phoneUrl}/events`) }
;(async () => { const dec = new TextDecoder(); for await (const b of phone.res.body) phone.text += dec.decode(b) })().catch(() => {})
const desktopShown = () => phone.text.split('\n').filter(l => l.startsWith('data:')).map(l => JSON.parse(l.slice(5)))
  .reduce((d, e) => (e.type === 'snapshot' ? e.desktop : e.type === 'desktop' ? e.shown : d), null)
await sleep(1000)
const onConnect = overlayOnScreen()
await click('Go live on phone')
await sleep(1000)
const afterGoLive = { screen: overlayOnScreen(), phone: desktopShown() }
await click('Start listening')
for (let i = 0; i < 40 && (await js(`document.querySelector('.live .row span')?.title`)) !== 'live'; i++) await sleep(500)
const err = await js(`document.querySelector('.bad')?.textContent ?? ''`)
if (err) { console.error('Capture failed:', err); await finish(1) }
await sleep(4000)   // capture warm-up: the first second of audio is often lost
console.log('Listening. Playing the interview…\n')

const turns = []
for (const [q, a] of SCRIPT) {
  say(INTERVIEWER, q)
  await click('Listening to them')                 // switch the moment they stop
  await sleep(7000)                                // answer streams
  const got = await js(`({ q: document.querySelector('section.answer .q')?.textContent ?? '', text: document.querySelector('section.answer .answer-text')?.textContent ?? '', latency: document.querySelector('[title^=Question]')?.textContent ?? '' })`)
  turns.push({ q, a, got })
  say(CANDIDATE, a)
  await click('Your turn')                         // back to listening the moment you stop
}
await sleep(4000)
await fetch(`${phoneUrl}/show`, { method: 'POST' })   // the phone's "Show on desktop"
await sleep(1000)
const afterShow = { screen: overlayOnScreen(), phone: desktopShown() }
const lines = await js(`[...document.querySelectorAll('.feed .line:not(.interim)')].map(el => ({ sp: el.querySelector('.who').textContent, text: [...el.childNodes].filter(n => n.nodeType === 3).map(n => n.textContent).join('') }))`)

// ---- checks -----------------------------------------------------------------
let fails = 0
const check = (ok, msg) => { if (!ok) fails++; console.log(`${ok ? '  ✓' : '  ✗'} ${msg}`) }
console.log('Phone mode:')
check(onConnect, 'overlay stayed on screen when the phone connected')
check(!afterGoLive.screen && afterGoLive.phone === false, `"Go live on phone" took the overlay off screen (on screen: ${afterGoLive.screen}, phone says shown: ${afterGoLive.phone})`)
check(afterShow.screen && afterShow.phone === true, `phone's "Show on desktop" brought it back (on screen: ${afterShow.screen}, phone says shown: ${afterShow.phone})`)
const phoneDone = phone.text.split('\n').filter(l => l.startsWith('data:') && JSON.parse(l.slice(5)).type === 'done').length
check(phoneDone >= SCRIPT.length, `phone received every answer (${phoneDone}/${SCRIPT.length})`)
turns.forEach((t, i) => {
  console.log(`Q${i + 1}: ${t.q}`)
  console.log(`    asked: ${t.got.q || '(none)'}   latency: ${t.got.latency || '-'}`)
  check(overlap(t.q, t.got.q) >= 0.7, `answer was for this question (${Math.round(overlap(t.q, t.got.q) * 100)}% of its words)`)
  const leaked = SCRIPT.flatMap(([q, a], j) => (j === i ? [a] : [q, a])).filter(s => overlap(s, t.got.q) >= 0.5)
  check(!leaked.length, `no other sentences mixed into the question${leaked.length ? `: "${leaked[0]}"` : ''}`)
  check(t.got.text.length > 80, 'an answer was written')
})
console.log('\nTranscript labels:')
for (const [q, a] of SCRIPT) {
  const qs = lines.filter(l => overlap(q, l.text) >= 0.5).map(l => l.sp)
  const as = lines.filter(l => overlap(a, l.text) >= 0.5).map(l => l.sp)
  check(qs.length === 1 && qs[0] === 'Them', `"${q.slice(0, 40)}…" → ${qs.join(', ') || 'missing'}`)
  check(as.length === 1 && as[0] === 'You', `"${a.slice(0, 40)}…" → ${as.join(', ') || 'missing'}`)
}
console.log(`\n${fails ? `FAIL: ${fails} check(s) failed` : 'PASS'}`)
await finish(fails ? 1 : 0)
