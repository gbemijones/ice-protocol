import { app, BrowserWindow, desktopCapturer, globalShortcut, ipcMain, Menu, nativeImage, screen, session, shell, systemPreferences, Tray } from 'electron'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { answer, extractCv, notes, solveScreenshot, type AnswerInput } from './claude'
import { Transcriber } from './deepgram'
import { phoneConnected, publish, startCompanion } from './companion'
import { isEcho } from '../shared/echo'

// macOS < 14.2 has no CoreAudio Tap, which Electron 39+ uses for loopback by default:
// the system-audio track arrives 'ended'. Force the ScreenCaptureKit path instead.
// Verified on macOS 13.7.8 / Electron 45.0.0.
const [maj, min] = process.getSystemVersion().split('.').map(Number)
if (process.platform === 'darwin' && (maj < 14 || (maj === 14 && min < 2))) {
  app.commandLine.appendSwitch('enable-features', 'MacLoopbackAudioForScreenShare,MacSckSystemAudioLoopbackOverride')
  app.commandLine.appendSwitch('disable-features', 'MacCatapLoopbackAudioForScreenShare')
}

let win: BrowserWindow
let current: { abort(): void } | null = null
let stt: Transcriber | null = null
let tray: Tray | null = null

const toggleOverlay = () => (win.isVisible() ? win.hide() : win.showInactive())
// Runs with a user gesture: getDisplayMedia refuses to start without one.
const toggleListen = () => win.webContents.executeJavaScript('window.iceToggleListen?.()', true)

// Menu-bar icon: the app has no Dock icon, so this is how you reach it without hotkeys.
function createTray() {
  tray = new Tray(nativeImage.createEmpty())
  tray.setTitle('❄')
  tray.setToolTip('The Ice Protocol')
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Show / hide overlay', accelerator: 'CommandOrControl+Shift+H', click: toggleOverlay },
    { label: 'Start / pause listening', accelerator: 'CommandOrControl+Shift+L', click: () => { if (!phoneConnected()) win.showInactive(); toggleListen() } },
    { label: 'Phone view…', click: () => { win.show(); win.webContents.send('hotkey', 'phone') } },
    { type: 'separator' },
    { label: 'Open sessions folder', click: async () => { const d = join(app.getPath('userData'), 'sessions'); await mkdir(d, { recursive: true }); shell.openPath(d) } },
    { type: 'separator' },
    { label: 'Quit The Ice Protocol', accelerator: 'CommandOrControl+Shift+Q', click: () => app.quit() },
  ]))
}

function createWindow() {
  const { width } = screen.getPrimaryDisplay().workAreaSize
  win = new BrowserWindow({
    width: 460, height: 640, x: width - 480, y: 40,
    transparent: true, frame: false, hasShadow: false,
    alwaysOnTop: true, skipTaskbar: true, resizable: true,
    // Keeps timers on time while hidden (phone view hides the overlay mid-call).
    webPreferences: { preload: join(__dirname, '../preload/index.js'), backgroundThrottling: false },
  })
  // The phone's desktop switch follows the overlay, however it was shown or hidden.
  win.on('show', () => publish({ type: 'desktop', shown: true }))
  win.on('hide', () => publish({ type: 'desktop', shown: false }))
  win.setContentProtection(true)                     // hidden from screen share / recording
  win.setAlwaysOnTop(true, 'screen-saver')            // above fullscreen Zoom/Meet
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })

  if (process.env.ELECTRON_RENDERER_URL) win.loadURL(process.env.ELECTRON_RENDERER_URL)
  else win.loadFile(join(__dirname, '../renderer/index.html'))
}

// Streams one Claude reply to the renderer. A new request cancels the one in flight.
function stream(id: string, question: string, kind: 'voice' | 'screen', start: (onText: (t: string) => void) => { abort(): void; done: Promise<unknown> }) {
  current?.abort()
  publish({ type: 'answer', id, question, kind })
  const s = start(t => { win.webContents.send('answer:chunk', id, t); publish({ type: 'chunk', id, text: t }) })
  current = s
  s.done
    .then(() => { win.webContents.send('answer:done', id); publish({ type: 'done', id }) })
    .catch(e => { if (current === s) win.webContents.send('answer:error', id, String(e?.message ?? e)) })
}

// Logical resolution + JPEG keeps a Retina screen well under the API's 5 MB image limit.
// desktopCapturer ignores content protection (verified on macOS 13.7.8), so the
// overlay is made transparent for the capture, or the model would read it.
async function screenshotJpeg(): Promise<string> {
  const { width, height } = screen.getPrimaryDisplay().size
  win.setOpacity(0)
  try {
    await new Promise(r => setTimeout(r, 120))   // let the compositor drop the window
    const [src] = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width, height } })
    if (!src) throw new Error('No screen source. Grant Screen Recording.')
    return src.thumbnail.toJPEG(85).toString('base64')
  } finally {
    win.setOpacity(1)
  }
}

// Renders a link in a hidden, isolated window (no preload, own session) so
// JavaScript-built portfolios (Framer, Notion, React) have text to read.
async function readLink(url: string): Promise<{ title: string; text: string }> {
  if (!/^https?:\/\//i.test(url)) throw new Error('Link must start with http:// or https://')
  const w = new BrowserWindow({ show: false, webPreferences: { partition: 'links', sandbox: true } })
  w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  w.webContents.setAudioMuted(true)
  try {
    await Promise.race([
      w.loadURL(url),
      new Promise((_, rej) => setTimeout(() => rej(new Error('Timed out loading the page')), 20000)),
    ])
    await new Promise(r => setTimeout(r, 1500))   // let client-side rendering settle
    const title: string = await w.webContents.executeJavaScript('document.title')
    const text: string = await w.webContents.executeJavaScript('document.body ? document.body.innerText : ""')
    return { title: title || url, text: text.replace(/\n{3,}/g, '\n\n').trim().slice(0, 15000) }
  } finally {
    w.destroy()
  }
}

app.whenReady().then(() => {
  app.dock?.hide()

  // Call audio: getDisplayMedia in the renderer lands here. 'loopback' = system audio
  // (ScreenCaptureKit on macOS 13, CoreAudio Tap on 14.2+).
  session.defaultSession.setDisplayMediaRequestHandler((_req, cb) => {
    // No sources = Screen Recording permission missing; deny instead of passing undefined.
    desktopCapturer.getSources({ types: ['screen'] })
      .then(([s]) => cb(s ? { video: s, audio: 'loopback' } : null))
      .catch(() => cb(null))
  })

  createWindow()
  createTray()

  ipcMain.handle('config', () => ({
    hasDeepgram: !!import.meta.env.MAIN_VITE_DEEPGRAM_API_KEY,
    hasAnthropic: !!import.meta.env.MAIN_VITE_ANTHROPIC_API_KEY,
    screen: systemPreferences.getMediaAccessStatus('screen'),
    mic: systemPreferences.getMediaAccessStatus('microphone'),
    packaged: app.isPackaged,
  }))
  ipcMain.on('open-privacy', (_e, pane: 'ScreenCapture' | 'Microphone') =>
    shell.openExternal(`x-apple.systempreferences:com.apple.preference.security?Privacy_${pane}`))
  // Electron doesn't trigger the macOS mic prompt by itself; ask explicitly.
  ipcMain.handle('ask-mic', () => systemPreferences.askForMediaAccess('microphone'))
  ipcMain.on('stt:start', (_e, language: string) => {
    stt?.stop()
    // What "Them" said in the last 6 s (finals + the live interim), to spot mic echo.
    let them: { t: string; at: number }[] = []
    let themInterim = ''
    const recentThem = () => { const cut = Date.now() - 6000; them = them.filter(x => x.at > cut); return [...them.map(x => x.t), themInterim] }
    stt = new Transcriber(import.meta.env.MAIN_VITE_DEEPGRAM_API_KEY ?? '', language, {
      interim: (sp, t) => {
        if (sp === 'Them') themInterim = t
        else if (isEcho(t, recentThem())) return
        win.webContents.send('stt:interim', sp, t)
      },
      final: (sp, t, spokenAt) => {
        if (sp === 'Them') { them.push({ t, at: Date.now() }); themInterim = '' }
        else if (isEcho(t, recentThem())) { win.webContents.send('stt:interim', sp, ''); return }
        win.webContents.send('stt:final', sp, t, Date.now(), spokenAt)   // renderer labels it and publishes to the phone
      },
      status: (s, d) => win.webContents.send('stt:status', s, d),
    })
  })
  ipcMain.on('publish-line', (_e, sp: 'Them' | 'You', text: string) => publish({ type: 'line', sp, text }))
  ipcMain.on('publish-phase', (_e, phase: 'listen' | 'answer' | 'off') => publish({ type: 'phase', phase }))
  ipcMain.on('stt:audio', (_e, pcm: ArrayBuffer) => stt?.send(pcm))
  ipcMain.on('stt:cut', (_e, at: number) => stt?.cut(at))
  ipcMain.on('stt:stop', () => { stt?.stop(); stt = null })
  ipcMain.on('answer', (_e, id: string, input: AnswerInput) => stream(id, input.question ?? '', 'voice', t => answer(input, t)))
  ipcMain.on('screenshot', async (_e, id: string, input: AnswerInput) => {
    try {
      const jpeg = await screenshotJpeg()
      stream(id, '', 'screen', t => solveScreenshot(input, jpeg, t))
    } catch (e) {
      win.webContents.send('answer:error', id, `Screenshot failed: ${String(e)}`)
    }
  })
  ipcMain.on('cancel', () => { current?.abort(); current = null })
  ipcMain.handle('extract-cv', (_e, pdfBase64: string) => extractCv(pdfBase64))
  // Entire-screen shares capture the overlay, so the user moves it to the phone by hand:
  // "Go live on phone" here, "Show on desktop" / "Hide from desktop" on the phone.
  // Nothing moves it on connect or disconnect, so a phone that drops or reconnects
  // never puts the overlay back on screen mid-share.
  ipcMain.handle('companion', () => startCompanion({
    answerNow: () => win.webContents.send('hotkey', 'answer'),
    desktop: show => (show ? win.showInactive() : win.hide()),
    phones: n => win.webContents.send('phones', n),
  }))
  ipcMain.on('hide-overlay', () => win.hide())
  ipcMain.handle('read-link', (_e, url: string) => readLink(url))
  const sessionsDir = join(app.getPath('userData'), 'sessions')
  ipcMain.handle('end-session', async (_e, input: AnswerInput, save: boolean) => {
    const text = input.transcript.trim() ? await notes(input) : '_Empty session._'
    if (!save) return { file: '', notes: text }
    await mkdir(sessionsDir, { recursive: true })
    const file = join(sessionsDir, `${new Date().toISOString().replace(/[:.]/g, '-')}.md`)
    await writeFile(file, `${text}\n\n---\n\n## Transcript\n\n${input.transcript}\n`)
    return { file, notes: text }
  })
  // Only files inside the sessions folder can be deleted.
  ipcMain.handle('delete-session', async (_e, file: string) => {
    const f = resolve(file)
    if (dirname(f) !== sessionsDir || !f.endsWith('.md')) throw new Error('Not a session file')
    await rm(f)
  })
  ipcMain.on('open-sessions', async () => { await mkdir(sessionsDir, { recursive: true }); shell.openPath(sessionsDir) })
  ipcMain.on('quit', () => app.quit())

  const keys: Record<string, () => void> = {
    'CommandOrControl+Shift+H': toggleOverlay,
    'CommandOrControl+Shift+Return': () => win.webContents.send('hotkey', 'answer'),
    'CommandOrControl+Shift+S': () => win.webContents.send('hotkey', 'screenshot'),
    'CommandOrControl+Shift+L': toggleListen,
    'CommandOrControl+Shift+Q': () => app.quit(),
  }
  for (const [k, fn] of Object.entries(keys)) {
    if (!globalShortcut.register(k, fn)) console.warn(`hotkey taken: ${k}`)
  }
})

// Call detection: poll window titles and tell the renderer when a meeting window appears.
// ponytail: title regex, misses renamed/localised windows; add process + mic-in-use checks if it does.
const CALL = /^Zoom Meeting|^Zoom Webinar|^Meet - |Microsoft Teams.*(Meeting|Call)|^Webex/i
let inCall = ''
function watchCalls() {
  setInterval(async () => {
    try {
      const wins = await desktopCapturer.getSources({ types: ['window'], thumbnailSize: { width: 0, height: 0 } })
      const hit = wins.find(w => CALL.test(w.name))?.name ?? ''
      if (hit !== inCall) win.webContents.send('call', hit)
      inCall = hit
    } catch { /* no screen permission yet */ }
  }, 4000)
}
app.whenReady().then(watchCalls)

app.on('will-quit', () => globalShortcut.unregisterAll())
app.on('window-all-closed', () => app.quit())
