// Is this utterance from the other side a question worth answering?
// ponytail: regex heuristic; swap for a tiny LLM classifier if it misfires on real calls.
const OPENERS = /^(so,?\s+)?(what|why|how|when|where|who|which|can|could|would|will|do|does|did|is|are|have|has|should|tell me|walk me|describe|explain|give me|talk me|share|imagine|suppose)\b/i
const ASKS = /\b(tell me about|walk me through|can you|could you|how would you|what would you|how do you|why do you|talk about)\b/i

export function isQuestion(text: string): boolean {
  const s = text.trim()
  if (s.split(/\s+/).length < 4) return false
  return s.endsWith('?') || OPENERS.test(s) || ASKS.test(s)
}
