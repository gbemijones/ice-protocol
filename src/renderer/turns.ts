import { isEcho } from '../shared/echo.ts'

// Manual turns: the user says who is talking with one switch, so labels never
// depend on telling voices apart in the audio (a mic next to speakers hears both).
//   listen: everything spoken is "Them" and builds up the question
//   answer: everything spoken is "You"
//
// Transcripts arrive 1-2 s after the words are spoken, so a sentence finished
// right before the switch often arrives right after it. Every utterance is
// therefore placed by when it was SPOKEN, never by when its text arrived.

export type Phase = 'listen' | 'answer'
interface Heard { sp: 'Them' | 'You'; text: string; at: number }

export class Turns {
  phase: Phase = 'listen'
  private switches: { at: number; phase: Phase }[] = [{ at: -Infinity, phase: 'listen' }]
  private heardLines: Heard[] = []

  private phaseAt(at: number): Phase {
    let p: Phase = 'listen'
    for (const s of this.switches) if (s.at <= at) p = s.phase
    return p
  }

  /** A finished utterance from either channel, with the time it was spoken. Null = duplicate (speaker bleed). */
  heard(text: string, spokenAt: number): Heard | null {
    const near = this.heardLines.filter(l => Math.abs(l.at - spokenAt) < 4000).map(l => l.text)
    if (isEcho(text, near)) return null
    const line: Heard = { sp: this.phaseAt(spokenAt) === 'listen' ? 'Them' : 'You', text, at: spokenAt }
    this.heardLines.push(line)
    this.heardLines = this.heardLines.filter(l => spokenAt - l.at < 120000)
    return line
  }

  /** Flip the switch at `now`. */
  toggle(now: number): Phase {
    this.phase = this.phase === 'listen' ? 'answer' : 'listen'
    this.switches.push({ at: now, phase: this.phase })
    return this.phase
  }

  /** The question for the latest "answer" switch: everything spoken in the listen window before it. */
  question(): string {
    const end = [...this.switches].reverse().find(s => s.phase === 'answer')
    if (!end) return ''
    const start = [...this.switches].reverse().find(s => s.phase === 'listen' && s.at < end.at)?.at ?? -Infinity
    return this.heardLines.filter(l => l.at >= start && l.at < end.at).sort((a, b) => a.at - b.at).map(l => l.text).join(' ')
  }

  /** True if this line belongs to the question of the answer currently showing (it arrived late). */
  isLateQuestionPart(line: Heard): boolean {
    const end = this.switches[this.switches.length - 1]
    return this.phase === 'answer' && line.sp === 'Them' && line.at < end.at
  }

  reset() {
    this.phase = 'listen'
    this.switches = [{ at: -Infinity, phase: 'listen' }]
    this.heardLines = []
  }
}
