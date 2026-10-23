// Captures call audio as two channels and hands interleaved 16 kHz Int16 PCM to main:
//   channel 0 = "Them" (system loopback), channel 1 = "You" (mic).
// Also reports per-channel levels so a silent track is visible, not mysterious.

export interface Levels { them: number; you: number }   // RMS 0..1 over the last ~100 ms
export interface TrackInfo { them: string; you: string } // label + readyState

// Interleaves 2 input channels into Int16 PCM; posts PCM + RMS every ~100 ms.
const WORKLET = `
class Pcm extends AudioWorkletProcessor {
  buf = new Int16Array(3200); n = 0; s0 = 0; s1 = 0
  process([input]) {
    const a = input[0], b = input[1] ?? input[0]
    if (!a) return true
    for (let i = 0; i < a.length; i++) {
      const x = Math.max(-1, Math.min(1, a[i])), y = Math.max(-1, Math.min(1, b[i]))
      this.s0 += x * x; this.s1 += y * y
      this.buf[this.n++] = x * 32767
      this.buf[this.n++] = y * 32767
      if (this.n === this.buf.length) {
        const frames = this.n / 2
        this.port.postMessage({ pcm: this.buf.buffer, them: Math.sqrt(this.s0 / frames), you: Math.sqrt(this.s1 / frames) }, [this.buf.buffer])
        this.buf = new Int16Array(3200); this.n = 0; this.s0 = 0; this.s1 = 0
      }
    }
    return true
  }
}
registerProcessor('pcm', Pcm)`

export class Capture {
  private ctx?: AudioContext
  private streams: MediaStream[] = []

  async start(onPcm: (pcm: ArrayBuffer) => void, onLevels: (l: Levels) => void): Promise<TrackInfo> {
    // Loopback audio needs a video track in the request; drop it right away.
    const them = await navigator.mediaDevices.getDisplayMedia({ audio: true, video: true })
    them.getVideoTracks().forEach(t => t.stop())
    const themTrack = them.getAudioTracks()[0]
    if (!themTrack) throw new Error('No system-audio track. Grant "Screen & System Audio Recording" to this app (or your terminal in dev), then restart it.')
    const me = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } })
    this.streams = [them, me]

    this.ctx = new AudioContext({ sampleRate: 16000 })
    await this.ctx.audioWorklet.addModule(URL.createObjectURL(new Blob([WORKLET], { type: 'text/javascript' })))
    const merger = this.ctx.createChannelMerger(2)
    this.ctx.createMediaStreamSource(new MediaStream([themTrack])).connect(merger, 0, 0)
    this.ctx.createMediaStreamSource(me).connect(merger, 0, 1)
    const node = new AudioWorkletNode(this.ctx, 'pcm', { numberOfOutputs: 0, channelCount: 2, channelCountMode: 'explicit' })
    merger.connect(node)
    node.port.onmessage = e => { onPcm(e.data.pcm); onLevels({ them: e.data.them, you: e.data.you }) }

    const info = (t?: MediaStreamTrack) => (t ? `${t.label || 'unnamed'} (${t.readyState})` : 'none')
    return { them: info(themTrack), you: info(me.getAudioTracks()[0]) }
  }

  stop() {
    this.streams.forEach(s => s.getTracks().forEach(t => t.stop()))
    this.streams = []
    this.ctx?.close()
    this.ctx = undefined
  }
}
