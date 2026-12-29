const offsets: Record<string, number> = { вчера: -1, сегодня: 0, завтра: 1, послезавтра: 2 }
const calendar = new Intl.DateTimeFormat('ru-RU', { timeZone: 'UTC', day: 'numeric', month: 'long' })
const spoken = [
  'час часу часа один одного', 'два двум двух', 'три трем трех', 'четыре четырем четырех',
  'пять пяти', 'шесть шести', 'семь семи', 'восемь восьми', 'девять девяти',
  'десять десяти', 'одиннадцать одиннадцати', 'двенадцать двенадцати',
]
const hours = new Map(spoken.flatMap((forms, index) => forms.split(' ').map(form => [form, index + 1] as const)))
export function clockHour(word: string) {
  return Number(word) || hours.get(word.toLowerCase().replaceAll('ё', 'е'))
}
const hourWords = /(?<![а-яё])(к|до|в) ([а-яё]+|[1-9]|1[0-2])(?: час(?:а|ам|ов)?)? (утра|утром|дня|дн[её]м|вечера|вечером|ночи|ночью)(?![а-яё])/giu

export function normalizeDates(text: string, date?: string) {
  const normalized = text.replace(hourWords, (match: string, prep: string, word: string, period: string) => {
    const number = clockHour(word)
    if (!number) return match
    const hour = number % 12 + (/дн|вечер/iu.test(period) ? 12 : 0)
    return prep.toLowerCase() + ' ' + String(hour).padStart(2, '0') + ':00'
  })
  if (!date) return normalized
  return normalized.replace(/(?<![а-яё])(вчера|сегодня|завтра|послезавтра)(?![а-яё])/giu, day => {
    const value = new Date(date + 'T00:00:00Z')
    value.setUTCDate(value.getUTCDate() + offsets[day.toLowerCase()])
    return calendar.format(value)
  })
}

const dayPattern = /(?<![\p{L}\d])(?:(?:[0-2]?\d|3[01]) (?:января|февраля|марта|апреля|мая|июня|июля|августа|сентября|октября|ноября|декабря)(?: \d{4})?|\d{1,2}[./]\d{1,2}(?:[./]\d{2,4})?|\d{4}-\d{2}-\d{2}|вчера|сегодня|завтра|послезавтра|понедельник[ау]?|вторник[ау]?|сред[уеы]|четверг[ау]?|пятниц[уеы]|суббот[уеы]|воскресень[яею])(?![\p{L}\d])/iu
const timePattern = /(?<![\d:])([01]?\d|2[0-3]):([0-5]\d)(?![\d:])/u

export function multipleDeadlines(text: string) {
  const { body } = deadline(text)
  return dayPattern.test(body) || timePattern.test(body)
}

export interface Deadline {
  day: string
  time: string
  preposition: string
}

// Separate a single deadline from the action so it can be withheld on disagreement.
export function deadline(text: string) {
  const dayMatch = dayPattern.exec(text)
  const dayPrefix = dayMatch && /(?:^|\s)(?:к|до|в|во|на|с|по)\s*$/iu.exec(text.slice(0, dayMatch.index))
  const day = dayMatch ? (dayPrefix?.[0] ?? '').trimStart() + dayMatch[0] : ''
  const time = timePattern.exec(text)
  const prefix = time && /(?:^|\s)(к|до|в|на)\s*$/iu.exec(text.slice(0, time.index))
  const value: Deadline = {
    day,
    time: time ? time[1].padStart(2, '0') + ':' + time[2] : '',
    preposition: prefix?.[1] ?? 'к',
  }
  const withoutTime = time ? text.replace((prefix?.[0] ?? '') + time[0], ' ') : text
  const body = (day ? withoutTime.replace(day, ' ') : withoutTime).replace(/\s+/gu, ' ').trim()
  return { ...value, body }
}
