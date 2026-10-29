// Speaker bleed: on laptop speakers the mic re-transcribes the other side.
// A "You" utterance that mostly repeats something "Them" said moments ago is echo.
// ponytail: word-overlap heuristic; replace with real AEC if it misfires.

const words = (s: string) => s.toLowerCase().match(/[\p{L}\p{N}']+/gu) ?? []

export function isEcho(you: string, recentThem: string[]): boolean {
  const w = words(you)
  if (w.length < 3) return false   // "yeah", "okay": too short to tell, keep
  return recentThem.some(t => {
    const seen = new Set(words(t))
    return w.filter(x => seen.has(x)).length / w.length >= 0.6
  })
}
