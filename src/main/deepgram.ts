// Deepgram live STT for 2-channel PCM: channel 0 = "Them" (system), 1 = "You" (mic).
// Lives in main so the API key never reaches the renderer.

export type Speaker = 'Them' | 'You'
export type SttStatus = 'connecting' | 'live' | 'reconnecting' | 'stopped'
export interface SttEvents {
  interim(speaker: Speaker, text: string): void
  final(speaker: Speaker, text: string, spokenAt: number): void   // one finished utterance; spokenAt = wall-clock ms it began
  status(s: SttStatus, detail?: string): void
}

const SPEAKERS: Speaker[] = ['Them', 'You']

export class Transcriber {
  private ws?: WebSocket
  private keepAlive?: NodeJS.Timeout
  private stopped = false
  // Finalized words not yet closed into an utterance, each with the wall-clock ms it was spoken.
  private pending: { w: string; at: number }[][] = [[], []]
  private cuts: number[] = []   // wall-clock ms of the user's switch presses: an utterance never spans one
  private audioStart = 0        // wall-clock ms of this connection's first audio byte (Deepgram's time 0)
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
      this.audioStart = 0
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
        const words: { word: string; punctuated_word?: string; start: number }[] =
          msg.channel?.alternatives?.[0]?.words?.length ? msg.channel.alternatives[0].words : t ? [{ word: t, start: msg.start ?? 0 }] : []
        for (const x of words) {
          const at = this.audioStart + x.start * 1000
          const last = this.pending[ch].at(-1)
          if (last && this.cuts.some(c => last.at < c && c <= at)) this.flush(ch)   // a switch fell between these words
          this.pending[ch].push({ w: x.punctuated_word ?? x.word, at })
        }
        if (msg.speech_final || msg.from_finalize) this.flush(ch)
        else if (this.pending[ch].length) this.on.interim(SPEAKERS[ch], this.text(ch))
      } else if (t) {
        this.on.interim(SPEAKERS[ch], `${this.text(ch)} ${t}`.trim())
      }
    } else if (msg.type === 'UtteranceEnd') {
      const ch = msg.channel?.[0]
      if (typeof ch === 'number') this.flush(ch)
      else { this.flush(0); this.flush(1) }
    }
  }

  private text(ch: number) {
    return this.pending[ch].map(x => x.w).join(' ')
  }

  private flush(ch: number) {
    const words = this.pending[ch]
    this.pending[ch] = []
    if (words.length) this.on.final(SPEAKERS[ch], words.map(x => x.w).join(' '), words[0].at)
  }

  send(pcm: ArrayBuffer) {
    if (this.ws?.readyState !== WebSocket.OPEN) return
    if (!this.audioStart) this.audioStart = Date.now()
    this.ws.send(pcm)
  }

  /** The user flipped the switch at `at`: no utterance may span it. Flush buffered audio now too. */
  cut(at: number) {
    this.cuts = [...this.cuts.filter(c => at - c < 60000), at]
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send('{"type":"Finalize"}')
  }

  stop() {
    this.stopped = true
    clearInterval(this.keepAlive)
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send('{"type":"CloseStream"}')
    this.ws?.close()
    this.on.status('stopped')
  }
}
