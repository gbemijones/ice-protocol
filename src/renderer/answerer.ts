import { isQuestion } from './question.ts'

// Decides when to (re)generate an answer from the other side's finished utterances.
//
// If "Them" keeps talking within `mergeMs` of a trigger, the pending answer is
// cancelled and regenerated for the merged question. Cancelling is not enough
// on its own: chunks from the old stream can still be in flight over IPC, so
// the UI must drop any chunk whose id is not `accepts()`-ed.
export type Kind = 'voice' | 'screen'

export class Answerer {
  private current: { id: string; question: string; at: number; kind: Kind } | null = null
  private seq = 0

  private start: (id: string, question: string, at: number, kind: Kind) => void
  private cancel: () => void
  auto: boolean
  private mergeMs: number

  constructor(start: (id: string, question: string, at: number, kind: Kind) => void, cancel: () => void, auto = true, mergeMs = 3000) {
    this.start = start
    this.cancel = cancel
    this.auto = auto
    this.mergeMs = mergeMs
  }

  /** A finished "Them" utterance. Returns the id of a new answer, if one started. */
  onThemFinal(text: string, now: number): string | null {
    const c = this.current
    // Only voice answers merge: talk after a screenshot answer is a new question.
    if (c?.kind === 'voice' && now - c.at <= this.mergeMs) {
      this.cancel()
      return this.trigger(`${c.question} ${text}`, now)
    }
    return this.auto && isQuestion(text) ? this.trigger(text, now) : null
  }

  /** Manual trigger (hotkey / button). */
  trigger(question: string, now: number, kind: Kind = 'voice'): string {
    const id = `a${++this.seq}`
    this.current = { id, question, at: now, kind }
    this.start(id, question, now, kind)
    return id
  }

  /** Only chunks for the live answer may reach the screen. */
  accepts(id: string): boolean {
    return id === this.current?.id
  }

  reset() {
    if (this.current) this.cancel()
    this.current = null
  }
}
