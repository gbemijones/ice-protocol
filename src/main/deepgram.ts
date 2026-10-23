// Deepgram live STT for 2-channel PCM: channel 0 = "Them" (system), 1 = "You" (mic).
// Lives in main so the API key never reaches the renderer.

export type Speaker = 'Them' | 'You'
export type SttStatus = 'connecting' | 'live' | 'reconnecting' | 'stopped'
export interface SttEvents {
  interim(speaker: Speaker, text: string): void
  final(speaker: Speaker, text: string): void   // one finished utterance
  status(s: SttStatus, detail?: string): void
}

const SPEAKERS: Speaker[] = ['Them', 'You']

export class Transcriber {
  private ws?: WebSocket
  private keepAlive?: NodeJS.Timeout
  private stopped = false
  private pending = ['', '']   // finalized words not yet closed into an utterance
  private key: string
  private language: string
  private on: SttEvents

  constructor(key: string, language: string, on: SttEvents) {
    this.key = key
    this.language = language
    this.on = on
    this.connect(1000)
  }

  private connect(delay: number) {
    this.on.status(delay > 1000 ? 'reconnecting' : 'connecting')
    const q = new URLSearchParams({
      model: 'nova-3', language: this.language, encoding: 'linear16', sample_rate: '16000',
      channels: '2', multichannel: 'true', interim_results: 'true', smart_format: 'true',
      endpointing: '400', utterance_end_ms: '1200',
    })
    const ws = new WebSocket(`wss://api.deepgram.com/v1/listen?${q}`, ['token', this.key])
    this.ws = ws
    ws.onopen = () => {
      this.on.status('live')
      this.keepAlive = setInterval(() => ws.readyState === WebSocket.OPEN && ws.send('{"type":"KeepAlive"}'), 8000)
    }
    ws.onmessage = e => this.handle(JSON.parse(String(e.data)))
    ws.onerror = () => {}   // onclose follows with the reason
    ws.onclose = ev => {
      clearInterval(this.keepAlive)
      if (this.stopped) return
      this.on.status('reconnecting', ev.reason || `closed (code ${ev.code})`)
      setTimeout(() => !this.stopped && this.connect(Math.min(delay * 2, 15000)), delay)
    }
  }

  private handle(msg: any) {
    if (msg.type === 'Results') {
      const ch: number = msg.channel_index?.[0] ?? 0
      const t: string = msg.channel?.alternatives?.[0]?.transcript ?? ''
      if (msg.is_final) {
        if (t) this.pending[ch] = `${this.pending[ch]} ${t}`.trim()
        if (msg.speech_final) this.flush(ch)
        else if (this.pending[ch]) this.on.interim(SPEAKERS[ch], this.pending[ch])
      } else if (t) {
        this.on.interim(SPEAKERS[ch], `${this.pending[ch]} ${t}`.trim())
      }
    } else if (msg.type === 'UtteranceEnd') {
      const ch = msg.channel?.[0]
      if (typeof ch === 'number') this.flush(ch)
      else { this.flush(0); this.flush(1) }
    }
  }

  private flush(ch: number) {
    const t = this.pending[ch]
    this.pending[ch] = ''
    if (t) this.on.final(SPEAKERS[ch], t)
  }

  send(pcm: ArrayBuffer) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(pcm)
  }

  stop() {
    this.stopped = true
    clearInterval(this.keepAlive)
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send('{"type":"CloseStream"}')
    this.ws?.close()
    this.on.status('stopped')
  }
}
