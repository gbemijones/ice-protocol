import { contextBridge, ipcRenderer } from 'electron'

const on = (ch: string, fn: (...a: any[]) => void) => {
  const h = (_e: unknown, ...a: any[]) => fn(...a)
  ipcRenderer.on(ch, h)
  return () => { ipcRenderer.removeListener(ch, h) }
}

type Speaker = 'Them' | 'You'
type Access = 'not-determined' | 'granted' | 'denied' | 'restricted' | 'unknown'
export interface Config { hasDeepgram: boolean; hasAnthropic: boolean; screen: Access; mic: Access; packaged: boolean }

const api = {
  config: (): Promise<Config> => ipcRenderer.invoke('config'),
  openPrivacy: (pane: 'ScreenCapture' | 'Microphone') => ipcRenderer.send('open-privacy', pane),

  askMic: (): Promise<boolean> => ipcRenderer.invoke('ask-mic'),
  publishLine: (sp: Speaker, text: string) => ipcRenderer.send('publish-line', sp, text),
  publishPhase: (phase: 'listen' | 'answer' | 'off') => ipcRenderer.send('publish-phase', phase),
  sttStart: (language: string) => ipcRenderer.send('stt:start', language),
  sttAudio: (pcm: ArrayBuffer) => ipcRenderer.send('stt:audio', pcm),
  sttStop: () => ipcRenderer.send('stt:stop'),
  onInterim: (fn: (sp: Speaker, text: string) => void) => on('stt:interim', fn),
  onFinal: (fn: (sp: Speaker, text: string, at: number, spokenAt: number) => void) => on('stt:final', fn),
  sttCut: (at: number) => ipcRenderer.send('stt:cut', at),
  onSttStatus: (fn: (s: string, detail?: string) => void) => on('stt:status', fn),

  answer: (id: string, input: unknown) => ipcRenderer.send('answer', id, input),
  screenshot: (id: string, input: unknown) => ipcRenderer.send('screenshot', id, input),
  cancel: () => ipcRenderer.send('cancel'),
  extractCv: (pdfBase64: string): Promise<string> => ipcRenderer.invoke('extract-cv', pdfBase64),
  endSession: (input: unknown, save: boolean): Promise<{ file: string; notes: string }> => ipcRenderer.invoke('end-session', input, save),
  deleteSession: (file: string): Promise<void> => ipcRenderer.invoke('delete-session', file),
  openSessions: () => ipcRenderer.send('open-sessions'),
  companion: (): Promise<{ url: string; qr: string; clients: number }> => ipcRenderer.invoke('companion'),
  onPhones: (fn: (n: number) => void) => on('phones', fn),
  hideOverlay: () => ipcRenderer.send('hide-overlay'),
  readLink: (url: string): Promise<{ title: string; text: string }> => ipcRenderer.invoke('read-link', url),
  quit: () => ipcRenderer.send('quit'),
  onChunk: (fn: (id: string, t: string) => void) => on('answer:chunk', fn),
  onDone: (fn: (id: string) => void) => on('answer:done', fn),
  onError: (fn: (id: string, err: string) => void) => on('answer:error', fn),
  onHotkey: (fn: (k: 'answer' | 'screenshot' | 'phone') => void) => on('hotkey', fn),
  onCall: (fn: (windowName: string) => void) => on('call', fn),
}

contextBridge.exposeInMainWorld('ice', api)
export type IceApi = typeof api
