import { checkedSuggestion } from '../shared/suggestion.ts'
import { runWorker } from './browserWorker.ts'
import type { ItemKind, MeetingInput } from './engine/types.ts'
import { errorCode, mac } from './mac.ts'

export async function runAnalysis(input: MeetingInput, signal: AbortSignal, allowEmpty = false) {
  signal.throwIfAborted()
  return runWorker(input, signal, allowEmpty)
}

const missedDetails = 'Не получилось сократить фразу с сохранением деталей. Попробуйте исправить текст вручную.'
const modelBusy = 'Модель уже обрабатывает текст. Повторите через несколько секунд.'
const modelUnavailable = 'Локальная модель недоступна. Текст можно изменить вручную.'

export async function suggest(text: string, kind: ItemKind): Promise<string> {
  if (text.length > 1000) throw new Error('Для сокращения выберите фразу до 1 000 знаков.')
  if (mac) {
    const raw = await mac.postMessage({ action: 'suggest', text, kind }).catch(reason => {
      throw new Error(errorCode(reason) === 'busy' ? modelBusy : modelUnavailable)
    })
    const suggestion = checkedSuggestion(text, raw, kind === 'question' || text.trimEnd().endsWith('?'))
    if (!suggestion) throw new Error(missedDetails)
    return suggestion
  }
  const response = await fetch('/api/shorten', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text, kind }), signal: AbortSignal.timeout(30_000),
  }).catch(() => undefined)
  if (response?.status === 422) throw new Error(missedDetails)
  if (response?.status === 429) throw new Error(modelBusy)
  if (!response?.ok) throw new Error(modelUnavailable)
  return (await response.json()).suggestion
}
