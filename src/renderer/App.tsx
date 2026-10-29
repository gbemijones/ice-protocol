import { useEffect, useRef, useState } from 'react'
import { Capture, type Levels } from './audio'
import { Answerer, type Kind } from './answerer'
import { Turns, type Phase } from './turns'
import { isQuestion } from './question'
import type { Config } from '../preload/index'

type Speaker = 'Them' | 'You'
type Model = 'claude-haiku-5-5' | 'claude-opus-5-5'
interface Line { sp: Speaker; text: string; at: number }
interface Link { url: string; title: string; text: string }
interface Settings { cv: string; cvName: string; extra: string; links: Link[]; instructions: string; language: string; model: Model; mode: 'manual' | 'auto'; auto: boolean; save: boolean }
interface Answer { id: string; question: string; kind: Kind; text: string; t0: number; latency?: number; done: boolean; error?: string }
type Notes = { notes: string; file: string } | { loading: true } | { error: string }

const SILENT = 0.0005   // RMS below this = no real samples
const SILENT_MS = 6000
const DEFAULTS: Settings = { cv: '', cvName: '', extra: '', links: [], instructions: '', language: 'en', model: 'claude-haiku-5-5', mode: 'manual', auto: true, save: true }

// Settings are a per-machine convenience; the app works without storage.
function load(): Settings {
  try { return { ...DEFAULTS, ...JSON.parse(localStorage.getItem('ice:settings') ?? '{}') } } catch { return DEFAULTS }
}
function save(s: Settings) {
  try { localStorage.setItem('ice:settings', JSON.stringify(s)) } catch { /* ignore */ }
}

export function App() {
  const [cfg, setCfg] = useState<Config | null>(null)
  const [settings, setSettingsState] = useState<Settings>(load)
  const [view, setView] = useState<'setup' | 'live' | 'notes'>('setup')
  const [notes, setNotes] = useState<Notes | null>(null)
  const [listening, setListening] = useState(false)
  const [error, setError] = useState('')
  const [levels, setLevels] = useState<Levels>({ them: 0, you: 0 })
  const [silent, setSilent] = useState({ them: false, you: false })
  const [stt, setStt] = useState<{ s: string; d?: string }>({ s: 'stopped' })
  const [lines, setLines] = useState<Line[]>([])
  const [interim, setInterim] = useState<Record<Speaker, string>>({ Them: '', You: '' })
  const [answer, setAnswer] = useState<Answer | null>(null)
  const [call, setCall] = useState('')
  const [phase, setPhase] = useState<Phase>('listen')
  const turns = useRef(new Turns())
  const [phone, setPhone] = useState<{ url: string; qr: string } | { error: string } | null>(null)
  const [phones, setPhones] = useState(0)   // phones connected to the phone view

  async function openPhone() {
    try { setPhone(await window.ice.companion()) } catch (e) { setPhone({ error: `Phone view failed: ${String(e)}` }) }
  }
  function togglePhone() {
    if (phone) setPhone(null)   // hides the panel; the phone stays connected
    else openPhone()
  }

  // Callbacks registered once read the latest values through refs.
  const settingsRef = useRef(settings); settingsRef.current = settings
  const linesRef = useRef(lines); linesRef.current = lines
  const listeningRef = useRef(listening); listeningRef.current = listening
  const cap = useRef<Capture | null>(null)
  const heard = useRef({ them: 0, you: 0, start: 0 })

  const setSettings = (patch: Partial<Settings>) => setSettingsState(s => { const n = { ...s, ...patch }; save(n); return n })

  const answerer = useRef<Answerer>(null as unknown as Answerer)
  if (!answerer.current) {
    answerer.current = new Answerer(
      (id, question, at, kind) => {
        setAnswer({ id, question, kind, text: '', t0: at, done: false })
        const input = sessionInput(settingsRef.current, linesRef.current, question)
        if (kind === 'screen') window.ice.screenshot(id, input)
        else window.ice.answer(id, input)
      },
      () => window.ice.cancel(),
      settings.auto,
    )
  }
  answerer.current.auto = settings.mode === 'auto' && settings.auto

  const manual = () => settingsRef.current.mode === 'manual'
  // Lines are kept in spoken order: a late-arriving sentence slots in where it was said.
  const show = (sp: Speaker, text: string, at: number) => {
    setLines(l => [...l, { sp, text, at }].sort((a, b) => a.at - b.at))
    window.ice.publishLine(sp, text)
  }
  const switchedAt = useRef(0)
  const answerTimer = useRef<number | null>(null)

  useEffect(() => {
    window.ice.config().then(setCfg)
    const offs = [
      window.ice.onSttStatus((s, d) => setStt({ s, d })),
      window.ice.onInterim((sp, text) => {
        // Manual: the switch says who is talking, whichever channel heard it.
        if (manual()) { const who = turns.current.phase === 'listen' ? 'Them' : 'You'; setInterim({ Them: '', You: '', [who]: text }) }
        else setInterim(i => ({ ...i, [sp]: text }))
      }),
      window.ice.onFinal((sp, text, at, spokenAt) => {
        if (manual()) {
          setInterim({ Them: '', You: '' })
          const line = turns.current.heard(text, spokenAt)
          if (!line) return
          show(line.sp, line.text, line.at)
          // Part of the question arrived after the switch: answer the full question again.
          if (turns.current.isLateQuestionPart(line) && answerTimer.current === null) {
            answerer.current.trigger(turns.current.question(), switchedAt.current)
          }
          return
        }
        setInterim(i => ({ ...i, [sp]: '' }))
        show(sp, text, at)
        if (sp === 'Them') answerer.current.onThemFinal(text, at)
      }),
      // Drop anything not for the live answer: a cancelled stream's chunks can still arrive.
      window.ice.onChunk((id, t) => {
        if (!answerer.current.accepts(id)) return
        setAnswer(a => a && a.id === id ? { ...a, text: a.text + t, latency: a.latency ?? Date.now() - a.t0 } : a)
      }),
      window.ice.onDone(id => setAnswer(a => a && a.id === id ? { ...a, done: true } : a)),
      window.ice.onError((id, err) => {
        if (answerer.current.accepts(id)) setAnswer(a => a && a.id === id ? { ...a, done: true, error: err } : a)
      }),
      window.ice.onHotkey(k => (k === 'answer' ? answerNow() : k === 'screenshot' ? solveScreen() : openPhone())),
      window.ice.onCall(setCall),
      window.ice.onPhones(setPhones),
    ]
    window.iceToggleListen = () => (listeningRef.current ? stop() : start())
    // Release capture on quit/reload so macOS isn't left holding a dead stream.
    const release = () => cap.current?.stop()
    window.addEventListener('beforeunload', release)
    offs.push(() => window.removeEventListener('beforeunload', release))
    return () => offs.forEach(f => f())
  }, [])

  // Flag a channel that has delivered no real samples at all, SILENT_MS after start.
  // (Pauses in conversation are normal; only a channel that never woke up is a fault.)
  useEffect(() => {
    if (!listening) return
    const t = setInterval(() => {
      const now = Date.now(), h = heard.current
      setSilent({ them: !h.them && now - h.start > SILENT_MS, you: !h.you && now - h.start > SILENT_MS })
    }, 1000)
    return () => clearInterval(t)
  }, [listening])

  // Manual: flips listen <-> answer; going to "answer" answers what they said since the last flip.
  function answerNow() {
    if (manual()) {
      const now = Date.now()
      const phase = turns.current.toggle(now)
      setPhase(phase)
      if (listeningRef.current) window.ice.publishPhase(phase)
      window.ice.sttCut(now)   // split any sentence at the press, and flush what's buffered
      if (phase === 'answer') {
        // Their last words are still being transcribed: give them a moment, then answer.
        switchedAt.current = now
        answerTimer.current = window.setTimeout(() => {
          answerTimer.current = null
          answerer.current.trigger(turns.current.question(), now)
        }, 700)
      }
      return
    }
    const lastThem = [...linesRef.current].reverse().find(l => l.sp === 'Them')
    answerer.current.trigger(lastThem?.text ?? '', Date.now())
  }

  function solveScreen() {
    answerer.current.trigger('', Date.now(), 'screen')
  }

  async function endCall() {
    stop()
    setView('notes')
    setNotes({ loading: true })
    try {
      const s = settingsRef.current
      setNotes(await window.ice.endSession(sessionInput(s, linesRef.current, ''), s.save))
    } catch (e) {
      setNotes({ error: String(e) })
    }
  }

  function newCall() {
    setLines([]); setAnswer(null); setNotes(null); setView('live')
  }

  async function start() {
    if (listeningRef.current) return
    setError(''); setView('live'); setSilent({ them: false, you: false })
    heard.current = { them: 0, you: 0, start: Date.now() }
    turns.current.reset(); setPhase('listen')
    const c = new Capture()
    try {
      if (!(await window.ice.askMic())) {
        throw new Error('Microphone access denied. Turn on The Ice Protocol in System Settings › Privacy & Security › Microphone, then restart it.')
      }
      window.ice.sttStart(settingsRef.current.language)
      await c.start(
        pcm => window.ice.sttAudio(pcm),
        l => {
          const now = Date.now()
          if (l.them > SILENT) heard.current.them = now
          if (l.you > SILENT) heard.current.you = now
          setLevels(l)
        },
        settingsRef.current.mode === 'auto',   // mic ducking only matters when labels come from the audio
      )
      cap.current = c
      setListening(true)
      window.ice.publishPhase('listen')   // the phone says "Not listening" until capture really runs
    } catch (e) {
      c.stop()
      window.ice.sttStop()
      const msg = e instanceof Error ? `${e.name}: ${e.message}` : String(e)
      setError(
        /Timeout starting video source|Could not start audio source/i.test(msg)
          ? `${msg}. macOS's screen-capture service is stuck (usually after an app quit mid-capture). In Terminal run: killall -9 replayd — then try again. If that fails, log out and back in.`
          : /NotAllowed|Invalid capture|Permission/i.test(msg)
            ? `${msg}. Screen & System Audio Recording is not granted. Grant it, then quit and reopen the app.`
            : msg)
      window.ice.config().then(setCfg)
    }
  }

  function stop() {
    cap.current?.stop(); cap.current = null
    window.ice.sttStop()
    answerer.current.reset()
    setListening(false)
    window.ice.publishPhase('off')
    setLevels({ them: 0, you: 0 })
  }

  return (
    <div className="shell">
      <header>
        <h1><span>❄</span> The Ice Protocol</h1>
        {view !== 'setup'
          ? <button className="ghost" onClick={() => setView('setup')} disabled={listening} title={listening ? 'Stop listening first' : ''}>Setup</button>
          : <button className="ghost" onClick={() => setView('live')}>Live</button>}
        {phones > 0
          ? <button onClick={() => window.ice.hideOverlay()} title="Hide this overlay; answers keep showing on your phone. Bring it back from the phone, ⌘⇧H or the menu-bar ❄.">📱 Go live on phone</button>
          : <button className="ghost" onClick={togglePhone} title="Show answers on your phone">📱</button>}
        <button className="ghost" onClick={() => window.ice.quit()} title="Quit (⌘⇧Q)">✕</button>
      </header>
      {phone && !phones && (
        <div className="phone row">
          {'error' in phone
            ? <span className="bad small">{phone.error}</span>
            : <>
                <img src={phone.qr} alt="QR code for the phone view" width={110} height={110} />
                <div className="small grow">
                  <b>Phone view</b>
                  <p className="muted" style={{ margin: '4px 0' }}>Scan with your phone on the same Wi-Fi. Then press "Go live on phone" to take this overlay off your screen before sharing your entire screen.</p>
                  <code className="url">{phone.url}</code>
                  <p className="muted" style={{ margin: '4px 0 0' }}>Keep the link private: it shows your transcript and answers.</p>
                </div>
              </>}
        </div>
      )}
      {call && !listening && (
        <div className="banner row">
          <span className="grow">📞 {call}</span>
          <button onClick={start}>Start listening</button>
        </div>
      )}
      {view === 'setup' && <Setup cfg={cfg} s={settings} set={setSettings} onStart={start} />}
      {view === 'live' && <Live {...{ settings, setSettings, listening, start, stop, endCall, error, levels, silent, stt, lines, interim, answer, answerNow, solveScreen, phase }} />}
      {view === 'notes' && notes && <NotesView notes={notes} onDelete={async f => { await window.ice.deleteSession(f); setNotes(n => n && 'notes' in n ? { ...n, file: '' } : n) }} onNew={newCall} />}
    </div>
  )
}

function Setup({ cfg, s, set, onStart }: { cfg: Config | null; s: Settings; set: (p: Partial<Settings>) => void; onStart: () => void }) {
  const [reading, setReading] = useState('')

  async function onFile(f: File | undefined) {
    if (!f) return
    setReading(`Reading ${f.name}…`)
    try {
      const text = f.type === 'application/pdf' || f.name.toLowerCase().endsWith('.pdf')
        ? await window.ice.extractCv(await toBase64(f))
        : await f.text()
      set({ cv: text, cvName: f.name })
      setReading('')
    } catch (e) {
      setReading(`Could not read ${f.name}: ${String(e)}`)
    }
  }

  return (
    <main>
      {cfg && (
        <section>
          <h2>Status</h2>
          <div className="row small wrap">
            <span className={cfg.hasDeepgram ? 'ok' : 'bad'}>{cfg.hasDeepgram ? '✓' : '✗'} Deepgram</span>
            <span className={cfg.hasAnthropic ? 'ok' : 'bad'}>{cfg.hasAnthropic ? '✓' : '✗'} Anthropic</span>
            <span className={cfg.screen === 'granted' ? 'ok' : 'bad'}>Screen &amp; audio: {cfg.screen}</span>
            <span className={cfg.mic === 'denied' ? 'bad' : 'ok'}>Mic: {cfg.mic}</span>
          </div>
          {cfg.screen !== 'granted' && <button className="ghost small" style={{ marginTop: 6 }} onClick={() => window.ice.openPrivacy('ScreenCapture')}>Open Screen Recording settings</button>}
        </section>
      )}
      <section>
        <h2>CV</h2>
        <div className="row">
          <label className="file">
            <input type="file" accept=".pdf,.txt,.md" onChange={e => onFile(e.target.files?.[0])} />
            {s.cvName ? 'Replace' : 'Upload PDF / text'}
          </label>
          <span className="small muted grow">{reading || (s.cvName ? `${s.cvName} · ${s.cv.length.toLocaleString()} chars` : 'No CV yet')}</span>
        </div>
        <textarea rows={5} value={s.cv} onChange={e => set({ cv: e.target.value })} placeholder="Or paste your CV text here." />
      </section>
      <section>
        <h2>Extra accomplishments</h2>
        <textarea rows={3} value={s.extra} onChange={e => set({ extra: e.target.value })} placeholder="Real wins that aren't on the CV. Used as evidence like the CV." />
      </section>
      <Links links={s.links} set={links => set({ links })} />
      <section>
        <h2>Instructions</h2>
        <textarea rows={3} value={s.instructions} onChange={e => set({ instructions: e.target.value })} placeholder="e.g. Interview for Senior PM at Acme. Keep answers short. I'm based in Lagos." />
      </section>
      <section>
        <h2>Session</h2>
        <div className="row wrap">
          <label className="small muted">Language</label>
          <input value={s.language} onChange={e => set({ language: e.target.value })} style={{ width: 60 }} title="Deepgram language code, or 'multi'" />
          <label className="small muted">Model</label>
          <select value={s.model} onChange={e => set({ model: e.target.value as Model })}>
            <option value="claude-haiku-5-5">Haiku 5.5 (fast)</option>
            <option value="claude-opus-5-5">Opus 5.5 (best)</option>
          </select>
          <label className="small muted">Mode</label>
          <select value={s.mode} onChange={e => set({ mode: e.target.value as Settings['mode'] })} title="Manual: you press ⌘⇧↩ when they finish asking. Automatic: the app works out who is talking (needs headphones).">
            <option value="manual">Manual switch (⌘⇧↩)</option>
            <option value="auto">Automatic (headphones)</option>
          </select>
          {s.mode === 'auto' && <label className="small row"><input type="checkbox" checked={s.auto} onChange={e => set({ auto: e.target.checked })} /> Auto-answer</label>}
          <label className="small row" title="Saves the transcript and AI notes as Markdown when you end a call"><input type="checkbox" checked={s.save} onChange={e => set({ save: e.target.checked })} /> Save sessions</label>
          <button className="ghost small" onClick={() => window.ice.openSessions()}>Open sessions folder</button>
        </div>
      </section>
      <button className="primary" onClick={onStart}>Start listening (⌘⇧L)</button>
    </main>
  )
}

interface LiveProps {
  settings: Settings; setSettings: (p: Partial<Settings>) => void
  listening: boolean; start: () => void; stop: () => void; endCall: () => void; solveScreen: () => void; error: string
  levels: Levels; silent: { them: boolean; you: boolean }; stt: { s: string; d?: string }
  lines: Line[]; interim: Record<Speaker, string>; answer: Answer | null; answerNow: () => void; phase: Phase
}

function Live(p: LiveProps) {
  const feed = useRef<HTMLDivElement>(null)
  useEffect(() => { feed.current?.scrollTo(0, feed.current.scrollHeight) }, [p.lines, p.interim])
  const dot = p.stt.s === 'live' ? 'ok' : p.stt.s === 'stopped' ? 'muted' : 'warn'

  return (
    <main className="live">
      <div className="row small">
        <span className={dot} title={p.stt.d ?? p.stt.s}>●</span>
        <Meter label="Them" v={p.levels.them} />
        <Meter label="You" v={p.levels.you} />
        {p.listening ? <button className="ghost small" onClick={p.stop} title="Pause listening (⌘⇧L)">Pause</button> : <button className="small" onClick={p.start}>Start</button>}
        <button className="ghost small" onClick={p.endCall} disabled={!p.lines.length} title="Stop and write call notes">End call</button>
      </div>
      <div className="row small">
        {p.settings.mode === 'auto' && <label className="row muted"><input type="checkbox" checked={p.settings.auto} onChange={e => p.setSettings({ auto: e.target.checked })} /> Auto</label>}
        <span className="muted">{p.settings.model === 'claude-opus-5-5' ? 'Opus' : 'Haiku'}</span>
        <span className="grow" />
        {p.answer?.latency != null && <span className={p.answer.latency <= 2000 ? 'ok' : 'warn'} title="Question end to first answer text">{(p.answer.latency / 1000).toFixed(1)}s</span>}
        <button className="ghost small" onClick={p.solveScreen} title="Screenshot the screen and solve what's on it">Solve screen ⌘⇧S</button>
        {p.settings.mode === 'auto' && <button className="small" onClick={p.answerNow}>Answer ⌘⇧↩</button>}
      </div>
      {p.settings.mode === 'manual' && (
        <button className={`switch switch-${p.phase}`} onClick={p.answerNow}>
          {p.phase === 'listen'
            ? <><b>🎧 Listening to them</b><span>Press ⌘⇧↩ when they finish asking</span></>
            : <><b>🗣 Your turn</b><span>Press ⌘⇧↩ for the next question</span></>}
        </button>
      )}
      {p.error && <p className="bad small">{p.error}</p>}
      {p.listening && p.silent.them && <p className="warn small">No call audio yet. Is the call playing on this Mac? If the Them meter never moves, check Screen &amp; System Audio Recording.</p>}
      {p.listening && p.silent.you && <p className="warn small">No mic audio yet. Check System Settings › Privacy › Microphone.</p>}

      <section className="answer">
        {!p.answer && <p className="muted small">{p.settings.mode === 'manual' ? 'Press ⌘⇧↩ when they finish asking. The answer appears here.' : p.settings.auto ? 'Answers appear when they ask a question.' : 'Press ⌘⇧↩ to answer the last question.'}</p>}
        {p.answer && (<>
          {p.answer.kind === 'screen'
            ? <p className="q small muted">Solving what's on screen…</p>
            : p.answer.question && <p className="q small muted">“{p.answer.question}”</p>}
          <AnswerText text={p.answer.text} />
          {!p.answer.done && !p.answer.text && <p className="muted small">Thinking…</p>}
          {p.answer.error && <p className="bad small">{p.answer.error}</p>}
        </>)}
      </section>

      <section className="feed" ref={feed}>
        {p.lines.slice(-40).map((l, i) => (
          <div className="line" key={i}>
            <span className={`who ${l.sp}`}>{l.sp}</span>{l.text}
            {l.sp === 'Them' && isQuestion(l.text) && <span className="tag">?</span>}
          </div>
        ))}
        {(['Them', 'You'] as const).map(sp => p.interim[sp] && (
          <div className="line interim" key={sp}><span className={`who ${sp}`}>{sp}</span>{p.interim[sp]}</div>
        ))}
        {!p.lines.length && !p.interim.Them && !p.interim.You && <p className="muted small">Transcript appears here.</p>}
      </section>
    </main>
  )
}

function Meter({ label, v }: { label: string; v: number }) {
  const pct = Math.min(100, Math.max(0, (20 * Math.log10(v + 1e-9) + 60) / 60 * 100))
  return (
    <span className="row grow"><span className="muted">{label}</span><span className="meter"><span style={{ width: `${pct}%` }} /></span></span>
  )
}

// "- " lines are key points; "⚠" sentences are claims not found in the background;
// ``` fences are code (screenshot solutions).
function AnswerText({ text }: { text: string }) {
  return (
    <div className="answer-text">
      {text.split(/```[\w+-]*\n?/).map((block, b) => b % 2
        ? <pre key={b}>{block}</pre>
        : block.split('\n').map((ln, i) => ln.startsWith('- ')
          ? <div className="point" key={`${b}-${i}`}>{ln.slice(2)}</div>
          : <p key={`${b}-${i}`}>{ln.split(/(⚠[^.!?]*[.!?]?)/).map((seg, j) => seg.startsWith('⚠') ? <mark key={j}>{seg}</mark> : seg)}</p>))}
    </div>
  )
}

function Links({ links, set }: { links: Link[]; set: (l: Link[]) => void }) {
  const [url, setUrl] = useState('')
  const [busy, setBusy] = useState('')
  const [err, setErr] = useState('')

  async function add(u: string) {
    u = u.trim()
    if (!u) return
    if (!/^https?:\/\//i.test(u)) u = `https://${u}`
    setBusy(u); setErr('')
    try {
      const { title, text } = await window.ice.readLink(u)
      if (text.length < 200) setErr(`Only ${text.length} characters found on ${u}. If the page is behind a login, paste its text into Extra accomplishments instead.`)
      set([...links.filter(l => l.url !== u), { url: u, title, text }])
      setUrl('')
    } catch (e) {
      setErr(`Couldn't read ${u}: ${e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': /, '') : e}`)
    }
    setBusy('')
  }

  return (
    <section>
      <h2>Links</h2>
      <p className="small muted" style={{ marginTop: 0 }}>Portfolio, LinkedIn, GitHub, case studies. The page text is used as evidence, like your CV.</p>
      <div className="row">
        <input className="grow" value={url} onChange={e => setUrl(e.target.value)} onKeyDown={e => e.key === 'Enter' && add(url)} placeholder="https://yourportfolio.com" disabled={!!busy} />
        <button onClick={() => add(url)} disabled={!!busy || !url.trim()}>{busy ? 'Reading…' : 'Add'}</button>
      </div>
      {err && <p className="warn small">{err}</p>}
      {links.map(l => (
        <div className="row small link" key={l.url}>
          <span className="grow" title={l.url}>{l.title} <span className="muted">· {l.text.length.toLocaleString()} chars</span></span>
          <button className="ghost small" onClick={() => add(l.url)} disabled={!!busy}>Refresh</button>
          <button className="ghost small" onClick={() => set(links.filter(x => x.url !== l.url))}>Remove</button>
        </div>
      ))}
    </section>
  )
}

function NotesView({ notes, onDelete, onNew }: { notes: Notes; onDelete: (file: string) => void; onNew: () => void }) {
  return (
    <main>
      {'loading' in notes && <p className="muted">Writing call notes…</p>}
      {'error' in notes && <p className="bad small">Couldn't write notes: {notes.error}</p>}
      {'notes' in notes && (<>
        <section className="notes">{notes.notes}</section>
        <div className="row small">
          {notes.file
            ? <>
                <span className="muted grow">Saved: {notes.file.split('/').pop()}</span>
                <button className="ghost small" onClick={() => window.ice.openSessions()}>Open folder</button>
                <button className="ghost small" onClick={() => onDelete(notes.file)}>Delete</button>
              </>
            : <span className="muted grow">Not saved.</span>}
        </div>
      </>)}
      <button className="primary" onClick={onNew}>New call</button>
    </main>
  )
}

function sessionInput(s: Settings, lines: Line[], question: string) {
  return {
    cv: s.cv, extra: s.extra, instructions: s.instructions, model: s.model, question,
    links: s.links.map(l => `## ${l.title} (${l.url})\n${l.text}`).join('\n\n'),
    transcript: lines.map(l => `${l.sp}: ${l.text}`).join('\n'),
  }
}

function toBase64(f: File): Promise<string> {
  return new Promise((res, rej) => {
    const r = new FileReader()
    r.onload = () => res(String(r.result).split(',')[1] ?? '')
    r.onerror = () => rej(r.error)
    r.readAsDataURL(f)
  })
}
