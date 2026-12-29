import { analyze, type MeetingInput } from './engine/index.ts'

export function analyzeText(input: MeetingInput, allowEmpty: boolean) {
  const items = analyze(input)
  if (!items.length && !allowEmpty) throw new Error('Не нашлось решений, задач или вопросов. Добавьте подробности встречи и повторите разбор.')
  return items
}
