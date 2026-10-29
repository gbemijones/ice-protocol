// Phone companion: a tiny LAN web page that mirrors answers and the transcript.
// Entire-screen shares capture the overlay (ScreenCaptureKit ignores content
// protection); a phone screen is never part of the share.
//
// Access needs a random per-run token in the URL. Anyone on the same network
// without it gets 404.

import { createServer, type ServerResponse } from 'node:http'
import { randomBytes } from 'node:crypto'
import { networkInterfaces } from 'node:os'
import QRCode from 'qrcode'

export type Event =
  | { type: 'answer'; id: string; question: string; kind: 'voice' | 'screen' }
  | { type: 'chunk'; id: string; text: string }
  | { type: 'done'; id: string }
  | { type: 'line'; sp: 'Them' | 'You'; text: string }
  | { type: 'phase'; phase: 'listen' | 'answer' | 'off' }
  | { type: 'desktop'; shown: boolean }

const token = randomBytes(4).toString('hex')
const clients = new Set<ServerResponse>()
let answer: { id: string; question: string; kind: string; text: string; done: boolean } | null = null
const lines: { sp: string; text: string }[] = []
let phase: 'listen' | 'answer' | 'off' = 'off'
let desktop = true
let info: { url: string; qr: string } | null = null
interface Handlers { answerNow(): void; desktop(show: boolean): void; phones(n: number): void }
let h: Handlers = { answerNow() {}, desktop() {}, phones() {} }

export const phoneConnected = () => clients.size > 0

export function publish(e: Event) {
  if (e.type === 'answer') answer = { id: e.id, question: e.question, kind: e.kind, text: '', done: false }
  else if (e.type === 'chunk' && answer?.id === e.id) answer.text += e.text
  else if (e.type === 'done' && answer?.id === e.id) answer.done = true
  else if (e.type === 'line') { lines.push({ sp: e.sp, text: e.text }); if (lines.length > 12) lines.shift() }
  else if (e.type === 'phase') phase = e.phase
  else if (e.type === 'desktop') desktop = e.shown
  const msg = `data: ${JSON.stringify(e)}\n\n`
  for (const c of clients) c.write(msg)
}

function lanIp(): string {
  for (const list of Object.values(networkInterfaces())) {
    for (const a of list ?? []) if (a.family === 'IPv4' && !a.internal) return a.address
  }
  return '127.0.0.1'
}

// The phone's switch shows or hides the desktop overlay; phones() reports how many are connected.
export async function startCompanion(handlers: Handlers): Promise<{ url: string; qr: string; clients: number }> {
  h = handlers
  if (!info) {
    const server = createServer((req, res) => {
      const [, t, action] = (req.url ?? '').split('?')[0].split('/')
      if (t !== token) { res.writeHead(404).end(); return }
      if (!action && req.method === 'GET') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }).end(PAGE)
      } else if (action === 'events') {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' })
        res.write(`data: ${JSON.stringify({ type: 'snapshot', answer, lines, phase, desktop })}\n\n`)
        clients.add(res)
        h.phones(clients.size)
        const ping = setInterval(() => res.write(': ping\n\n'), 15000)
        req.on('close', () => { clients.delete(res); clearInterval(ping); h.phones(clients.size) })
      } else if (action === 'answer' && req.method === 'POST') {
        h.answerNow()
        res.writeHead(204).end()
      } else if ((action === 'show' || action === 'hide') && req.method === 'POST') {
        h.desktop(action === 'show')
        res.writeHead(204).end()
      } else {
        res.writeHead(404).end()
      }
    })
    const port = await new Promise<number>((resolve, reject) => {
      // Report the port actually bound: when 47800 is taken, the fallback must not hand out 47800.
      server.once('listening', () => resolve((server.address() as { port: number }).port))
      server.once('error', () => server.listen(0, '0.0.0.0'))   // 47800 taken: any free port
      server.listen(47800, '0.0.0.0')
      setTimeout(() => reject(new Error('Companion server did not start')), 5000)
    })
    const url = `http://${lanIp()}:${port}/${token}`
    info = { url, qr: await QRCode.toDataURL(url, { margin: 1, width: 220 }) }
  }
  return { ...info, clients: clients.size }
}

const PAGE = `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="theme-color" content="#0c1018"><title>Ice</title>
<style>
  :root { --bg:#0c1018; --text:#e8eef6; --muted:rgba(232,238,246,.55); --ice:#7dd3fc; --warn:#fbbf24; --border:rgba(255,255,255,.1) }
  * { box-sizing: border-box }
  body { margin:0; padding:16px 16px calc(96px + env(safe-area-inset-bottom)); background:var(--bg); color:var(--text);
         font:17px/1.5 -apple-system,BlinkMacSystemFont,system-ui,sans-serif; -webkit-text-size-adjust:100% }
  #status { font-size:12px; color:var(--muted); margin-bottom:10px }
  #q { color:var(--muted); font-style:italic; font-size:14px; margin:0 0 10px }
  .point { color:var(--ice); font-weight:600; padding-left:14px; position:relative }
  .point::before { content:"•"; position:absolute; left:0 }
  p { margin:0 0 10px }
  mark { background:rgba(251,191,36,.2); color:var(--warn); border-radius:3px }
  pre { background:rgba(0,0,0,.4); border:1px solid var(--border); border-radius:8px; padding:10px; overflow-x:auto; font:13px/1.45 ui-monospace,Menlo,monospace }
  #lines { margin-top:18px; border-top:1px solid var(--border); padding-top:10px; font-size:13px; color:var(--muted) }
  #lines b { color:var(--ice) } #lines b.You { color:#4ade80 }
  #desk { float:right; margin:-4px 0 0 8px; padding:6px 10px; font:600 13px system-ui; color:var(--text);
          background:transparent; border:1px solid var(--border); border-radius:10px }
  #now { position:fixed; left:16px; right:16px; bottom:calc(16px + env(safe-area-inset-bottom)); padding:16px; font:600 17px system-ui;
           color:var(--text); background:rgba(125,211,252,.25); border:1px solid rgba(125,211,252,.5); border-radius:14px }
</style></head>
<body>
<button id="desk" hidden></button>
<div id="status">Connecting…</div>
<p id="q"></p>
<div id="answer"><p style="color:var(--muted)">Answers appear here.</p></div>
<div id="lines"></div>
<button id="now">Answer now</button>
<script>
  const $ = id => document.getElementById(id)
  let cur = null, text = ''
  function render() {
    const box = $('answer'); box.textContent = ''
    text.split(/\`\`\`[\\w+-]*\\n?/).forEach((block, b) => {
      if (b % 2) { const pre = document.createElement('pre'); pre.textContent = block; box.appendChild(pre); return }
      for (const ln of block.split('\\n')) {
        const el = document.createElement(ln.startsWith('- ') ? 'div' : 'p')
        if (ln.startsWith('- ')) { el.className = 'point'; el.textContent = ln.slice(2) }
        else for (const seg of ln.split(/(⚠[^.!?]*[.!?]?)/)) {
          if (seg.startsWith('⚠')) { const m = document.createElement('mark'); m.textContent = seg; el.appendChild(m) }
          else el.appendChild(document.createTextNode(seg))
        }
        box.appendChild(el)
      }
    })
  }
  function setAnswer(a) {
    cur = a.id; text = a.text || ''
    $('q').textContent = a.kind === 'screen' ? 'Solving what’s on screen…' : (a.question ? '“' + a.question + '”' : '')
    render()
  }
  // Same switch as the overlay: listening -> "Answer now", answering -> "Next question".
  function setPhase(p) {
    $('now').textContent = p === 'answer' ? 'Next question' : 'Answer now'
    $('status').textContent = p === 'answer' ? 'Live · your turn' : p === 'listen' ? 'Live · listening to them' : 'Not listening · press ⌘⇧L on your Mac'
  }
  // Switch for the Mac's overlay: hide it before sharing your entire screen, show it to use the Mac.
  let desk = true
  function setDesktop(shown) {
    desk = shown; $('desk').hidden = false
    $('desk').textContent = shown ? '🖥 Hide from desktop' : '🖥 Show on desktop'
  }
  function addLine(l) {
    const d = document.createElement('div'); const b = document.createElement('b')
    b.textContent = l.sp + ' '; b.className = l.sp; d.append(b, document.createTextNode(l.text))
    $('lines').appendChild(d); while ($('lines').children.length > 6) $('lines').firstChild.remove()
  }
  const es = new EventSource(location.pathname + '/events')
  es.onopen = () => $('status').textContent = 'Live'
  es.onerror = () => $('status').textContent = 'Reconnecting…'
  es.onmessage = m => {
    const e = JSON.parse(m.data)
    if (e.type === 'snapshot') { if (e.answer) setAnswer(e.answer); $('lines').textContent = ''; e.lines.forEach(addLine); setPhase(e.phase); setDesktop(e.desktop) }
    else if (e.type === 'phase') setPhase(e.phase)
    else if (e.type === 'desktop') setDesktop(e.shown)
    else if (e.type === 'answer') setAnswer({ ...e, text: '' })
    else if (e.type === 'chunk' && e.id === cur) { text += e.text; render() }   // stale ids ignored
    else if (e.type === 'line') addLine(e)
  }
  $('now').onclick = () => fetch(location.pathname + '/answer', { method: 'POST' })
  $('desk').onclick = () => fetch(location.pathname + (desk ? '/hide' : '/show'), { method: 'POST' })
</script>
</body></html>`
