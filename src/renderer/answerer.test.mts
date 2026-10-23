import assert from 'node:assert/strict'
import { Answerer } from './answerer.ts'

const started: [string, string][] = []
let cancels = 0
const a = new Answerer((id, q) => started.push([id, q]), () => cancels++)

// 1. A question triggers an answer.
const id1 = a.onThemFinal('Tell me about a time you led a project.', 0)
assert.equal(id1, 'a1')
assert.deepEqual(started.at(-1), ['a1', 'Tell me about a time you led a project.'])

// 2. Interviewer keeps talking 2s later (not itself a question):
//    old answer cancelled, regenerated with the merged question.
const id2 = a.onThemFinal('Ideally one where things went wrong.', 2000)
assert.equal(cancels, 1)
assert.equal(id2, 'a2')
assert.equal(started.at(-1)![1], 'Tell me about a time you led a project. Ideally one where things went wrong.')

// 3. Stale chunks from the cancelled stream must not reach the screen.
assert.equal(a.accepts('a1'), false)
assert.equal(a.accepts('a2'), true)

// 4. Merge window is measured from the latest trigger (2000): 4900 still merges.
const id3 = a.onThemFinal('And what you learned.', 4900)
assert.equal(cancels, 2)
assert.equal(started.at(-1)![1], 'Tell me about a time you led a project. Ideally one where things went wrong. And what you learned.')
assert.equal(a.accepts(id2!), false)
assert.equal(a.accepts(id3!), true)

// 5. Past the window, small talk does not trigger or cancel anything.
assert.equal(a.onThemFinal('Okay, great, thanks for that.', 9000), null)
assert.equal(cancels, 2)
assert.equal(a.accepts(id3!), true)

// 6. Past the window, a new question starts fresh (no merge, no cancel).
const id4 = a.onThemFinal('How do you handle conflict on a team?', 12000)
assert.equal(started.at(-1)![1], 'How do you handle conflict on a team?')
assert.equal(cancels, 2)
assert.equal(a.accepts(id3!), false)
assert.equal(a.accepts(id4!), true)

// 7. Auto off: questions don't trigger; manual trigger still works and still merges.
const b = new Answerer((id, q) => started.push([id, q]), () => cancels++, false)
assert.equal(b.onThemFinal('What is your biggest weakness?', 0), null)
const m = b.trigger('What is your biggest weakness?', 100)
b.onThemFinal('Be honest.', 1500)
assert.equal(b.accepts(m), false)
assert.equal(started.at(-1)![1], 'What is your biggest weakness? Be honest.')

// 8. Screenshot answers never merge with speech that follows them.
const kinds: string[] = []
let c3 = 0
const c = new Answerer((_id, _q, _at, kind) => kinds.push(kind), () => c3++)
const shot = c.trigger('', 0, 'screen')
assert.equal(c.onThemFinal('Okay, take your time with that.', 1000), null)
assert.equal(c3, 0)
assert.equal(c.accepts(shot), true)
c.onThemFinal('And can you also explain the complexity?', 2000)   // a question: fresh voice answer
assert.deepEqual(kinds, ['screen', 'voice'])
assert.equal(c3, 0)
assert.equal(c.accepts(shot), false)

console.log('answerer.test: ok')
