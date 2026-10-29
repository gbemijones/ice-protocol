import assert from 'node:assert/strict'
import { isEcho } from './echo.ts'

const them = ['Tell me about a time you led a difficult project.', 'And what did you learn from it?']

// Bleed: the mic re-transcribes their words, with small differences.
assert.ok(isEcho('Tell me about the time you led a difficult project', them))
assert.ok(isEcho('what did you learn from it', them))
// The user's own answer is kept, even when it reuses some of their words.
assert.ok(!isEcho('So the project I led was the checkout redesign at Paystack', them))
assert.ok(!isEcho('I learned to bring stakeholders in earlier', them))
// Too short to judge: kept.
assert.ok(!isEcho('Yeah, sure.', them))
// Nothing recent from them: never echo.
assert.ok(!isEcho('Tell me about a time you led a difficult project.', []))

console.log('echo.test: ok')
