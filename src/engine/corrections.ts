import { actionText, isName, timeQuestion, verbFor, type Action } from './actions.ts'
import { clockHour, deadline } from './dates.ts'
import type { Statement } from './statements.ts'
import type { ReviewItem } from './types.ts'

type TimeChange = { type: 'time'; time: string; prep?: string; old?: string }
type Cancellation = { type: 'cancel'; verb: string; object: string; paused: boolean; addressed?: string }
export interface Change {
  correction: TimeChange | Cancellation
  evidence: ReviewItem
  task: Action
  definite: boolean
}

function timeChange(text: string): TimeChange | undefined {
  // "Не к 5, а к 6 вечера": the explicit period resolves the new time.
  // The shortened old hour is only a comparison against an existing deadline.
  const pair = /^(?:нет[,!]? )?не (?:(?:к|до|в|на) )?([а-яё]+|\d{1,2}(?::\d{2})?)[, ]+а (.+)$/iu.exec(text)
  const short = /^(?:нет|точнее|поправка|вернее|исправляюсь)[,:!]? (.+)$/iu.exec(text)
  const move = /^(?:срок переносим|переносим(?: срок)?|новый срок)[:,]? ((?:на|к|до) .+)$/iu.exec(text)
  const change = pair?.[2] ?? short?.[1] ?? move?.[1]
  if (!change) return
  const next = /^(?:(к|до|в|на) )?((?:[01]?\d|2[0-3]):[0-5]\d|1[3-9]|2[0-3])$/iu.exec(change)
  if (!next) return
  const time = next[2].includes(':') ? deadline(next[2]).time : next[2] + ':00'
  return { type: 'time', old: pair?.[1], time, prep: move ? undefined : next[1]?.toLowerCase() }
}

function sameHour(old: string | undefined, time: string) {
  if (!old) return true
  if (old.includes(':')) return deadline(old).time === time
  const hour = clockHour(old)
  return hour && time.endsWith(':00') &&
    (hour === Number(time.slice(0, 2)) || hour <= 12 && hour % 12 === Number(time.slice(0, 2)) % 12)
}

// Equate forms of the same action, never just a shared noun ("рисуем" vs "печатаем").
const variants = [
  'отправить отправляем отправлять отправляй отправляйте отправляю отправку отправка',
  'прислать присылаем присылать присылай присылайте',
  'разослать рассылаем рассылать рассылай рассылку рассылка',
  'выслать высылаем высылать высылай',
  'подготовить готовим готовить готовь подготовку подготовка',
  'проверить проверяем проверять проверяй проверку проверка',
  'напечатать печатаем печатать печатай распечатываем печать распечатать',
  'нарисовать рисуем рисовать рисуй',
  'согласовать согласовываем согласовывать согласование',
  'опубликовать публикуем публиковать публикуй публикацию публикация',
  'запустить запускаем запускать запускай запуск',
  'оплатить оплачиваем оплачивать оплачивай оплату оплата',
  'подписать подписываем подписывать подписывай подписание',
  'заказать заказываем заказывать заказывай заказ',
  'сделать делаем делать делай',
]
const forms = new Map(variants.flatMap(group => {
  const words = group.split(' ')
  return words.map(word => [word, words[0]] as const)
}))
const ongoing = new Map(variants.map(group => {
  const [verb, , infinitive] = group.split(' ')
  return [verb, infinitive]
}))

function actionOf(word: string) {
  const infinitive = verbFor(word)?.infinitive ?? word
  return forms.get(infinitive) ?? verbFor(word)?.infinitive
}

function cancellation(text: string): Cancellation | undefined {
  if (!/(?:^|\s)(?:не|отменяем|отменили|отмена|откладываем|отложили|отбой)(?=\s|$)/iu.test(text) ||
      /(?:^|\s)(?:если|ли|или|бы|не отменяем|не откладываем)(?:\s|$)/iu.test(text)) return
  let body = text.replace(/^(?:стоп|нет|решили|решено|договорились|решение)[,!: .]+/iu, '')
  const name = /^([А-ЯЁ][а-яё-]+), /u.exec(body)
  const addressed = name && isName(name[1]) ? name[1] : undefined
  if (addressed) body = body.slice(addressed.length + 2)
  body = body.replace(/(^| )не (?:надо|нужно|будем|буду|стоит) (?:пока )?/iu, '$1не ')
    .replace(/(^| )([а-яё]+ть) не (?:надо|нужно|будем|буду|стоит)$/iu, '$1не $2')
  const words = body.toLowerCase().replace(/, (?:там|а |пока|так как|потому|сначала|уже|ведь).*/u, '').split(/[, ]+/u)
  const negation = words.indexOf('не')
  const withdrawn = words.findIndex(word => /^(?:отменяем|отменили|отмена|откладываем|отложили|отбой)$/u.test(word))
  const index = negation >= 0 ? negation + 1 : withdrawn >= 0 ? words.findIndex(word => forms.has(word)) : -1
  const verb = actionOf(words[index] ?? '')
  if (negation >= 0 && !verb || !verb && withdrawn === -1) return
  const object = words.filter((word, i) => i !== index && i !== negation && i !== withdrawn &&
    !/^(?:пока|сейчас|мы|я|его|е[её]|их|больше|пожалуйста|надо|нужно|задачу|задача)$/u.test(word)).join(' ')
  return { type: 'cancel', verb: verb ?? '', object, addressed,
    paused: /(?:^|\s)(?:пока|сейчас|откладываем|отложили)(?:\s|$)/iu.test(text) }
}

function objectTerms(text: string) {
  return new Set((text.toLowerCase().replaceAll('ё', 'е').match(/[\p{L}\d]+/gu) ?? [])
    .filter(word => !/^(?:в|на|для|к|по|с)$/u.test(word))
    .map(word => word.length > 3 ? word.replace(/(?:ом|ам|ов|а|у|е|ы|и|я|ю)$/u, '') : word))
}

function matchesTask(action: Action, change: Cancellation) {
  if (change.addressed && change.addressed !== action.owner) return false
  const words = action.object.toLowerCase().split(' ')
  const verb = action.verb ? actionOf(action.verb.infinitive) : forms.get(words[0])
  if (change.verb && verb !== change.verb) return false
  if (!change.object) return true
  const task = objectTerms(!action.verb && verb ? words.slice(1).join(' ') : action.object)
  const target = objectTerms(change.object)
  return task.size > 0 && target.size > 0 && ([...target].every(word => task.has(word)) ||
    [...task].every(word => target.has(word)))
}

// Bind corrections before duplicate tasks are combined. Only the original order
// within one source establishes that a speaker corrected their own promise.
export function bindCorrections(rows: Statement[]) {
  const tasks = rows.flatMap((row, index) => row.action
    ? [{ row, index, lastTimeIndex: index, task: row.action, source: row.item.sources[0] }] : [])
  const byIndex = new Map(tasks.map(task => [task.index, task]))
  const candidates = new Map<string, typeof tasks>()
  for (const task of tasks) {
    for (const key of [...objectTerms(task.task.object), '@' + task.task.owner]) {
      const entries = candidates.get(key) ?? []
      entries.push(task)
      candidates.set(key, entries)
    }
  }
  const superseded = new Set<Statement>()
  const result = rows.filter((row, index) => {
    if (row.action || row.mode === 'suggestion' || row.mode === 'unassigned' ||
        row.item.kind === 'question' && row.mode !== 'unknown' && row.mode !== 'declined') return true
    const correction = timeChange(row.topic) ?? cancellation(row.topic)
    if (!correction) return true
    const source = row.item.sources[0]
    const speaker = source.speaker
    // Include neighbouring turns and bounded lookups across notes and transcript.
    // A long recording can repeat the same topic hundreds of times.
    const possible = new Set<typeof tasks[number]>()
    for (let i = index - 4; i <= index + 4; i++) {
      const task = byIndex.get(i)
      if (task) possible.add(task)
    }
    const terms = correction.type === 'cancel' ? objectTerms(correction.object) : ['@' + speaker]
    for (const key of terms) {
      for (const task of candidates.get(key)?.slice(-12) ?? []) possible.add(task)
    }
    let matches = [...possible].filter(task => {
      const local = task.source.material === source.material
      const distance = index - task.index
      if (correction.type === 'time') {
        // A second correction refers to the last stated time, not necessarily
        // the time in the original promise. Keep all versions as evidence.
        const last = task.row.changes?.at(-1)?.correction
        const current = last?.type === 'time' ? last.time : task.task.time
        if (!current || !sameHour(correction.old, current)) return false
        if (!local) return correction.old && speaker && speaker === task.task.owner
        const gap = index - task.lastTimeIndex
        if (!correction.old && gap !== 1) return false
        return gap > 0 && gap <= 4 && source.line - rows[task.lastTimeIndex].item.sources[0].line <= 4
      }
      if (!correction.object && (!local || distance !== 1 && row.item.sources[0] !== rows[task.index + 1]?.item.sources[0])) return false
      return matchesTask(task.task, correction)
    })
    if (correction.type === 'time') {
      const local = matches.filter(task => task.source.material === source.material)
      if (local.length) matches = local
      const personal = matches.filter(task => speaker && speaker === task.task.owner)
      if (personal.length) matches = personal
    } else {
      const renewed = matches.find(match => match.source.material === source.material && match.index > index)
      matches = matches.filter(match => match.source.material !== source.material || match.index < index)
      // A later explicit promise in this transcript can renew the same task.
      // Keep the earlier wording as evidence, without transferring its deadline.
      if (renewed && matches.every(match => match.source.material === source.material &&
          match.task.owner === renewed.task.owner && match.task.verb?.third === renewed.task.verb?.third &&
          match.task.object === renewed.task.object)) {
        const earlier = [...matches.map(match => match.row.item), row.item]
        const latest = renewed.row.item
        latest.sources = [...new Set([...latest.sources, ...earlier.flatMap(item => item.sources)])]
        latest.links = [...new Set([...latest.links, ...earlier.flatMap(item => item.links)])]
        for (const match of matches) superseded.add(match.row)
        return false
      }
    }
    if (!matches.length) {
      if (correction.type === 'cancel' && (row.mode === 'unknown' || row.mode === 'declined') &&
          /(?:^|\s)(?:не [а-яё]+ем|отменяем|отменили|откладываем|отложили)(?:\s|$)/iu.test(row.topic)) {
        row.item.kind = 'decision'
        row.item.text = row.topic.replace(/^стоп[,.!] /iu, '').replace(/^./u, letter => letter.toUpperCase()) + '.'
        delete row.item.excludedByDefault
        delete row.declinedBy
        row.mode = undefined
      }
      return true
    }
    for (const match of matches) {
      const definite = matches.length === 1 && match.source.material === source.material &&
        match.source.speaker === speaker && speaker === match.task.owner && index - match.lastTimeIndex === 1
      if (correction.type === 'time') match.lastTimeIndex = index
      match.row.changes ??= []
      match.row.changes.push({ correction, task: match.task, evidence: row.item, definite })
    }
    return false
  })
  return result.filter(row => !superseded.has(row))
}

export function reviewed(row: Statement): ReviewItem {
  const item = row.item
  const changes = row.changes ?? []
  if (changes.length) {
    item.sources = [...new Set([...item.sources, ...changes.flatMap(change => change.evidence.sources)])]
    item.links = [...new Set([...item.links, ...changes.flatMap(change => change.evidence.links)])]
  }
  const declined = row.mode === 'unassigned' && row.declinedBy && isName(row.declinedBy)
  if (item.kind === 'question' && (declined || row.mode === 'uncertain')) {
    item.review = { type: 'owner', summary: declined ? 'Исполнитель не подтвердил задачу.' : 'Имя указано под вопросом.',
      options: [{ label: 'Оставить вопрос', kind: 'question', text: item.text }] }
  }
  const change = changes.find(entry => entry.correction.type === 'cancel') ?? changes.at(-1)
  if (!change || item.kind !== 'task') return item
  const { task, correction } = change
  const conflict = item.conflict
  delete item.conflict
  if (correction.type === 'cancel') {
    const verb = ongoing.get(correction.verb)
    const work = task.verb && verb ? [verb, task.object].filter(Boolean).join(' ')
      : 'выполнять задачу «' + [task.verb?.infinitive, task.object].filter(Boolean).join(' ') + '»'
    item.review = { type: 'cancel', summary: correction.paused ? 'Задачу поставили на паузу.' : 'Возможно, задачу отменили.',
      options: [
        { label: 'Подтвердить отмену', kind: 'decision', text: (correction.paused ? 'Пока не ' : 'Не ') + work + '.' },
        { label: 'Оставить задачу', kind: 'task', text: item.text },
      ] }
    item.kind = 'question'
    item.text = 'Нужно ли ' + work + '?'
  } else {
    const updated = actionText({ ...task, time: correction.time, preposition: correction.prep ?? task.preposition })
    const definite = changes.every(entry => entry.definite && entry.task === task) && !conflict
    const question = timeQuestion(task, false)
    const variants = changes.toReversed().flatMap(({ correction: value, task: original }) =>
      value.type === 'time' ? [{ label: value.time, text: actionText({ ...original, time: value.time,
        preposition: value.prep ?? original.preposition }) }] : [])
    variants.push(...conflict?.options ?? [{ label: task.time, text: actionText(task) }])
    const options = [...new Map(variants.map(o => [o.label, { ...o, kind: 'task' as const }])).values()]
    item.review = { type: 'time', summary: definite ? 'Автор уточнил срок.' : 'В разговоре прозвучали разные сроки.', options }
    item.kind = definite ? 'task' : 'question'
    item.text = definite ? updated : question
  }
  return item
}
