import assert from 'node:assert/strict'
import { isQuestion } from './question.ts'

assert.ok(isQuestion('Tell me about a time you led a project.'))
assert.ok(isQuestion('So how would you design a URL shortener'))
assert.ok(isQuestion('And I was wondering, can you explain closures?'))
assert.ok(isQuestion('What is your biggest weakness?'))
assert.ok(!isQuestion('Okay.'))
assert.ok(!isQuestion('Yeah, sounds good, thanks.'))
assert.ok(!isQuestion('Great, that makes a lot of sense to me.'))
console.log('question.test: ok')
