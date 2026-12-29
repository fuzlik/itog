import { analyzeText } from './analyzeText.ts'
import type { MeetingInput } from './engine/types.ts'

self.onmessage = ({ data }: MessageEvent<{ input: MeetingInput; allowEmpty: boolean }>) => {
  try {
    self.postMessage({ items: analyzeText(data.input, data.allowEmpty) })
  } catch (reason) {
    self.postMessage({ error: reason instanceof Error ? reason.message : 'Не удалось разобрать встречу.' })
  }
}
