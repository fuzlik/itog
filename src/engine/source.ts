import type { MeetingInput, Source } from './types.ts'

const clock = /^(?:\[|\()?((?:\d{1,2}:)?\d{1,2}:[0-5]\d)(?:[.,]\d{1,3})?(?:,? \d{1,2}[./]\d{1,2}[./]\d{2,4})?(?:\]|\))?(?=\s|$|[-–—])/u
const speaker = /^(@?[\p{Lu}][\p{L}.'’_-]{1,39}(?:\s+[\p{Lu}][\p{L}.'’_-]{1,39}){0,2}|@[\w.-]{2,40}|(?:Спикер|Участник|Speaker) \d{1,3})\s*(?:\[(\d{1,2}:\d{2}(?::\d{2})?)\]\s*)?[:：]\s*/u
const labels = /^(?:договорились|решени[ея]|решено|решили|задач[аи]|вопросы?|нужно|план|итог[и]?|срок|обсудили|заметки|уточнить|важно|предложени[ея]|ответственный|открытые вопросы|кто|когда|где|что|инфо|ссылка|дата|встреча|тема|проект|название|предложил[аи]?|согласовали|утвердили)$/iu

export function withoutBullet(value: string) {
  return value.trim().replace(/^(?:[-–—•*▪]|\d{1,3}[.)])\s+/u, '')
}

function parseLine(value: string, material: number, line: number): Source {
  const source: Source = { material, line, text: value.trim() }
  let body = withoutBullet(source.text)
  const time = clock.exec(body)
  if (time) {
    source.at = time[1]
    body = body.slice(time[0].length).replace(/^\s*[-–—]?\s*/u, '')
  }
  const author = speaker.exec(body)
    ?? (time && /^([\p{Lu}][\p{L}’-]{1,39}(?: [\p{Lu}][\p{L}’-]{1,39})?)\s+[-–—]\s+/u.exec(body))
  if (author && !labels.test(author[1]) && body.length > author[0].length) {
    source.speaker = author[1]
    if (author[2]) source.at = author[2]
    source.text = body.slice(author[0].length)
  } else if (time) {
    source.text = body
  }
  return source
}

export function parseSources(input: MeetingInput): Source[] {
  if (!Array.isArray(input?.materials) || !input.materials.length || input.materials.some(t => typeof t !== 'string' || !t.trim())) {
    throw new Error('Вставьте заметки, переписку или расшифровку.')
  }
  if (input.materials.length > 2) throw new Error('Добавьте не более двух текстов.')
  if (input.materials.reduce((length, text) => length + text.length, 0) > 100_000) {
    throw new Error('Сократите материалы до 100 000 знаков.')
  }
  if (input.date) {
    const date = new Date(input.date + 'T00:00:00Z')
    if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date) || !Number.isFinite(date.valueOf()) || date.toISOString().slice(0, 10) !== input.date) {
      throw new Error('Укажите корректную дату встречи.')
    }
  }
  return input.materials.flatMap((material, index) => material
    .split(/\r\n?|\n/u)
    .map((text, line) => parseLine(text, index, line + 1))
    .filter(source => source.text))
}

// Keep quotes untouched. Only remove web URLs from the editable message.
export function extractLinks(text: string) {
  const links = new Set<string>()
  const body = text.replace(/https?:\/\/[^\s<>"«»]+/giu, raw => {
    let url = raw.replace(/[.,!?;:]+$/u, '')
    if (url.endsWith(')') && !url.includes('(')) url = url.slice(0, -1)
    links.add(url)
    return ''
  }).replace(/\(\s*\)/gu, '').replace(/\s+/gu, ' ').trim()
  return { body, links: [...links] }
}
