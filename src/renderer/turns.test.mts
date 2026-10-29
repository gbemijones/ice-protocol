import assert from 'node:assert/strict'
import { Turns } from './turns.ts'

const t = new Turns()

// Listening: both channels hear the interviewer; the bleed copy is dropped.
assert.equal(t.heard('Tell me about a time you led a difficult project.', 1000)?.sp, 'Them')
assert.equal(t.heard('Tell me about the time you led a difficult project', 1050), null)

// THE BUG: they finish at 4000, the user switches at 4200, but the text of their
// last sentence (spoken 3000) only arrives after the switch. It must still be
// "Them" and part of the question.
t.toggle(4200)
const late = t.heard('Ideally one where things went wrong.', 3000)
assert.equal(late?.sp, 'Them')
assert.equal(t.isLateQuestionPart(late!), true)
assert.equal(t.question(), 'Tell me about a time you led a difficult project. Ideally one where things went wrong.')

// Answering: the user's words are "You".
const mine = t.heard('So a difficult project I led was the checkout redesign.', 5000)
assert.equal(mine?.sp, 'You')
assert.equal(t.isLateQuestionPart(mine!), false)

// Same race the other way: user switches back at 9000; the tail of their answer
// (spoken 8000) arrives later and must stay "You", not join the next question.
t.toggle(9000)
assert.equal(t.heard('And conversion went up twelve percent.', 8000)?.sp, 'You')
assert.equal(t.heard('Why do you want this role?', 9500)?.sp, 'Them')
t.toggle(11000)
assert.equal(t.question(), 'Why do you want this role?')

// Reset clears everything.
t.reset()
assert.equal(t.phase, 'listen')
assert.equal(t.question(), '')

console.log('turns.test: ok')
