import { actionText, timeQuestion, unassigned, type Action } from './actions.ts'
import { deadline } from './dates.ts'
import { bindCorrections, reviewed } from './corrections.ts'
import { parseSources } from './source.ts'
import { statements, type Statement } from './statements.ts'
import type { MeetingInput, ReviewItem } from './types.ts'

export { parseSources } from './source.ts'
export type * from './types.ts'

function joined(left: ReviewItem, right: ReviewItem, text: string): ReviewItem {
  return {
    ...left, text,
    links: [...new Set([...left.links, ...right.links])],
    sources: [...new Set([...left.sources, ...right.sources])],
  }
}

function combineActions(a: ReviewItem, x: Action, b: ReviewItem, y: Action): ReviewItem {
  const base = !x.verb && y.verb ? y : x
  const daysDiffer = Boolean(x.day && y.day && x.day.toLowerCase() !== y.day.toLowerCase())
  const timesDiffer = Boolean(x.time && y.time && x.time !== y.time)
  const shared: Action = {
    ...base,
    day: daysDiffer ? '' : x.day || y.day,
    time: timesDiffer || daysDiffer ? '' : x.time || y.time,
    preposition: x.time ? x.preposition : y.preposition,
  }
  const task = joined(a, b, actionText(shared))
  if (timesDiffer || daysDiffer) {
    task.conflict = {
      question: timeQuestion(base, daysDiffer),
      options: [x, y].map(variant => ({
        label: daysDiffer ? [variant.day, variant.time].filter(Boolean).join(' ') : variant.time,
        text: actionText({ ...base, day: variant.day || shared.day, time: variant.time, preposition: variant.preposition }),
      })),
      split: [a, b].map(item => ({ ...item, id: item.id + '-part' })),
    }
  }
  return task
}

const irrelevant = /^(?:решили|решено|решение|согласовали|предлагаю|давайте|договорились|сегодня|завтра|может|будет|нужно|только|сразу|чтобы|потом|марта|мая)$/u

function terms(text: string) {
  // Russian case endings can change while the core object stays the same.
  const words = text.toLowerCase().replaceAll('ё', 'е').match(/[\p{L}\d]+/gu) ?? []
  return new Set(words.filter(w => w.length >= 3 && !irrelevant.test(w)).map(word => word
    .replace(/(?:иями|ениям|ением|ений|ием|ия|ии|ию|ие|ой|ом|ов|ый|ая|ою|а|у|ы|е|и|я|ю)$/u, '')
    .slice(0, 7)))
}

function overlaps(x: Set<string>, y: Set<string>) {
  return [...x].some(word => y.has(word))
}

function sameObject(x: Set<string>, y: Set<string>) {
  if (!overlaps(x, y)) return false
  return [...x].every(word => y.has(word)) || [...y].every(word => x.has(word))
}

function resolveSuggestions(rows: Statement[]) {
  // Preserve earlier proposals as context only where the actual agreement settles them.
  const output: Statement[] = []
  for (const row of rows) {
    if (row.item.kind === 'decision') {
      const confirmed = terms(row.item.text)
      const context: ReviewItem[] = []
      for (let i = output.length - 1; i >= 0; i--) {
        const previous = output[i]
        if (previous.mode !== 'suggestion' || previous.item.sources[0].material !== row.item.sources[0].material ||
            row.item.sources[0].line - previous.item.sources[0].line > 4) break
        if (!overlaps(terms(previous.topic), confirmed)) continue
        context.unshift(previous.item)
        output.splice(i, 1)
      }
      for (const earlier of context.reverse()) {
        row.item = { ...joined(earlier, row.item, row.item.text), id: row.item.id, kind: 'decision' }
      }
    }
    output.push(row)
  }
  return output
}

function merge(row: Statement, other: Statement, x: Set<string>, y: Set<string>): ReviewItem | undefined {
  const a = row.item
  const b = other.item
  // A later refusal may be in a separate transcript, in either input order.
  const task = row.action ?? other.action
  const declinedBy = row.declinedBy ?? other.declinedBy
  const reply = row.declinedBy ? row : other
  if (task && declinedBy === task.owner &&
      (overlaps(x, y) || task.time && deadline(reply.topic).time === task.time)) {
    const question = task.verb ? unassigned(task.verb.infinitive + ' ' + task.object)
      : 'Кто возьмёт задачу «' + task.object + '» и к какому сроку?'
    const item = joined(a, b, question)
    delete item.conflict
    return { ...item, kind: 'question' }
  }
  if (a.kind !== b.kind || a.conflict || b.conflict) return
  if (a.text === b.text) return joined(a, b, a.text)
  const crossSource = a.sources[0].material !== b.sources[0].material
  if (row.action && other.action) {
    if (!sameObject(x, y)) return
    if (row.action.verb && other.action.verb && row.action.verb.third !== other.action.verb.third) return
    if (row.action.owner !== other.action.owner) {
      if (!crossSource || !row.action.verb || !other.action.verb) return
      return {
        ...joined(a, b, unassigned(row.action.verb.infinitive + ' ' + row.action.object)), kind: 'question',
        review: { type: 'owner', summary: 'В источниках указаны разные исполнители.',
          options: [
            { label: row.action.owner, kind: 'task', text: a.text },
            { label: other.action.owner, kind: 'task', text: b.text },
          ] },
      }
    }
    return combineActions(a, row.action, b, other.action)
  }
  if (!crossSource) return
  if (row.mode === 'uncertain' && other.mode === 'unassigned' && sameObject(x, y)) return joined(a, b, b.text)
  if (row.mode === 'unassigned' && other.mode === 'uncertain' && sameObject(x, y)) return joined(a, b, a.text)
  if (a.kind === 'decision') {
    const common = [...x].filter(word => y.has(word))
    if (common.length < 2) return
    const left = deadline(a.text)
    const right = deadline(b.text)
    const relative = /^(?:вчера|сегодня|завтра|послезавтра)$/iu
    const first = a.text.split(/[.!] /u, 1)[0]
    const second = b.text.split(/[.!] /u, 1)[0]
    const exclusive = /(?:только|огранич|исключительно)/iu
    const inclusive = /(?:для всех|всем|каждому|для любых)/iu
    const scopeDiffers = exclusive.test(first) && inclusive.test(second) || exclusive.test(second) && inclusive.test(first)
    const explicitConflict = scopeDiffers || /(?:^|\s)не\s/iu.test(first) !== /(?:^|\s)не\s/iu.test(second)
    if (left.day && right.day && relative.test(left.day) !== relative.test(right.day) &&
        left.time === right.time && !explicitConflict) {
      // Without a meeting date, “tomorrow” and a calendar day aren't necessarily inconsistent.
      return joined(a, b, relative.test(left.day) ? a.text : b.text)
    }
    if ((left.day && right.day && left.day !== right.day) || (left.time && right.time && left.time !== right.time) ||
        explicitConflict) {
      return { ...joined(a, b, 'Какой вариант согласован — «' + a.text + '» или «' + b.text + '»?'), kind: 'question' }
    }
    if (left.day && left.day === right.day && exclusive.test(first) && exclusive.test(second) || sameObject(x, y)) {
      return joined(a, b, a.text.length > b.text.length ? a.text : b.text)
    }
  }
}

export function analyze(input: MeetingInput): ReviewItem[] {
  const all = resolveSuggestions(bindCorrections(statements(parseSources(input), input.date)))
  const rows = all.filter(row => row.mode !== 'unknown')
  const unknown = all.filter(row => row.mode === 'unknown')
  // Context that does not read as a commitment stays available for inspection.
  // Never send hundreds of narrative fragments to the recipient as questions.
  if (!rows.length) rows.push(...unknown.filter(row => !row.item.excludedByDefault).slice(0, 5))
  if (!rows.length) return []
  const output: Statement[] = []
  const keywords: Set<string>[] = []
  const candidates = new Map<string, number[]>()
  for (const row of rows) {
    const keys = terms(row.topic)
    const owner = row.action?.owner ?? row.declinedBy
    const indexKeys = owner ? [...keys, '@owner:' + owner] : keys
    const possible = new Set<number>()
    for (const key of indexKeys) {
      // Limit comparisons for long transcripts full of repeated words.
      for (const index of candidates.get(key)?.slice(-12) ?? []) possible.add(index)
    }
    let merged = false
    for (const i of possible) {
      const item = merge(output[i], row, keywords[i], keys)
      if (!item) continue
      output[i].item = item
      if (row.changes) {
        output[i].changes ??= []
        output[i].changes!.push(...row.changes)
      }
      if (item.kind === 'question' && (row.action || output[i].action || row.mode === 'unassigned')) {
        output[i].action = undefined
        output[i].declinedBy ??= row.declinedBy
        output[i].mode = output[i].mode === 'uncertain' && !output[i].declinedBy ? 'uncertain' : 'unassigned'
      } else if (item.kind === 'question' && row.mode === 'uncertain' && !output[i].declinedBy) {
        output[i].mode = 'uncertain'
      }
      merged = true
      break
    }
    if (!merged) {
      const index = output.length
      output.push(row)
      keywords.push(keys)
      for (const key of indexKeys) {
        const entries = candidates.get(key) ?? []
        entries.push(index)
        candidates.set(key, entries)
      }
    }
  }
  const items = output.map(reviewed)
  const included = new Set(rows)
  const extra = unknown.filter(row => !included.has(row))
  if (extra.length > 10) {
    items.push({
      id: 'context', kind: 'question', excludedByDefault: true,
      text: 'Что важно добавить из остальных фрагментов встречи?',
      sources: [...new Set(extra.flatMap(row => row.item.sources))],
      links: [...new Set(extra.flatMap(row => row.item.links))],
    })
  } else {
    for (const row of extra) items.push({ ...row.item, excludedByDefault: true })
  }
  return items
}
