import { analyzeText } from '../src/analyzeText.ts'
import type { MeetingInput } from '../src/engine/types.ts'

// The app loads a local document. Give WebKit time to paint before extracting items.
export async function runWorker(input: MeetingInput, signal: AbortSignal, allowEmpty = false) {
  await new Promise(resolve => setTimeout(resolve, 16))
  signal.throwIfAborted()
  return analyzeText(input, allowEmpty)
}
