import type { ItemKind, ReviewItem } from '../engine/types.ts'
import { extractLinks } from '../engine/source.ts'
import { deadline } from '../engine/dates.ts'

export interface Content {
  text: string
  kind: ItemKind
  question: string
  /** Part of the version so undo also restores the pending check. */
  checked?: boolean
}

export interface Row {
  item: ReviewItem
  added?: boolean
  excluded?: boolean
  draft?: Content
  versions: Content[]
  separated?: boolean
  parts?: Row[]
}

export function createRow(item: ReviewItem): Row {
  const { text, kind, conflict } = item
  return { item, excluded: item.excludedByDefault, versions: [{ text, kind, question: conflict?.question ?? '' }] }
}

export function newRow(id: string): Row {
  const row = createRow({ id, text: '', kind: 'task', links: [], sources: [] })
  return { ...row, added: true, draft: row.versions[0] }
}

export function save(row: Row, content: Content): Row {
  const { text, kind, question } = content
  const next: Content = { text: text.trim(), kind, question: kind === 'task' ? question.trim() : '' }
  if (!next.text) return row
  const current = row.versions[0]
  if (next.text === current.text && next.question === current.question && kind === current.kind) {
    return { ...row, draft: undefined }
  }
  if (row.item.review || row.item.conflict && (kind !== 'task' || !next.question)) next.checked = true
  const history = current.text ? row.versions : []
  return { ...row, versions: [next, ...history], draft: undefined }
}

export function undo(row: Row): Row {
  return row.versions.length > 1 ? { ...row, versions: row.versions.slice(1) } : row
}

export function pendingCheck(row: Row): string | undefined {
  const current = row.versions[0]
  if (row.excluded || row.separated || current.checked) return
  if (row.item.review) return row.item.review.summary
  if (row.item.conflict && current.kind === 'task' && current.question) {
    return 'Разные сроки — ' + row.item.conflict.options.map(o => o.label).join(' и ')
  }
}

export function resolveCheck(row: Row, index?: number): Row {
  if (row.draft || !pendingCheck(row)) return row
  const option = index === undefined ? undefined : row.item.review?.options[index]
  if (index !== undefined && !option) return row
  const next = option ? { kind: option.kind, text: option.text, question: '' } : row.versions[0]
  return { ...row, versions: [{ ...next, checked: true }, ...row.versions] }
}

// Mask spans by UTF-16 length so that offsets still refer to the unmodified
// string. Times in links, quoted titles and meeting descriptions are not due times.
function editableDeadline(text: string, item: ReviewItem) {
  const clean = text.replace(/https?:\/\/[^\s<>"«»]+|«[^»]*»|„[^“”]*[“”]|“[^”]*”|"[^"]*"|`[^`]*`/gu,
    span => '_'.repeat(span.length))
  const options = item.conflict!.options.map(o => deadline(o.text))
  const clocks = Array.from(clean.matchAll(/(?<![\p{L}\d:])(?:(к|до|в|на)\s+)?(?:[01]?\d|2[0-3]):[0-5]\d(?![\d:])/giu))
  // Prefer an explicit deadline to any earlier event time ("встреча в 10:00 к 16:00").
  const clock = clocks.filter(token => /^(к|до)$/iu.test(token[1])).at(-1)
    ?? clocks.filter(token => !token[1] && /^[.!?…]*$/u.test(deadline(clean.slice(token.index + token[0].length)).body)).at(-1)
    ?? clocks.filter(token => options.some(o => o.time === deadline(token[0]).time &&
      (!token[1] || o.preposition === token[1].toLowerCase()))).at(-1)
  const day = deadline(clean).day
  return { clock, day, dayIndex: day ? clean.indexOf(day) : -1 }
}

export function selectedOption(row: Row): number {
  const { kind, text, question } = row.versions[0]
  if (kind !== 'task' || question || !row.item.conflict) return -1
  const { clock, day } = editableDeadline(text, row.item)
  const time = clock ? deadline(clock[0]).time : ''
  return row.item.conflict.options.findIndex(option => {
    if (text === option.text) return true
    const due = deadline(option.text)
    return time === due.time && (day === due.day || !day && option.label === time)
  })
}

// Apply edits from the end of the string to keep the offsets stable. In
// particular, switching back to a question removes only the chosen deadline.
function withDeadline(text: string, item: ReviewItem, target: string): string {
  if (text === item.text || item.conflict?.options.some(o => o.text === text)) return target
  const before = editableDeadline(text, item)
  const after = deadline(target)
  const changeDay = item.conflict!.options.some(o => deadline(o.text).day !== deadline(item.text).day)
  const clock = after.time ? after.preposition + ' ' + after.time : ''
  const edits: { start: number; old: string; replacement: string }[] = []
  if (before.clock) edits.push({ start: before.clock.index, old: before.clock[0], replacement: clock })
  if (before.day && (changeDay || !before.clock && clock)) {
    const day = changeDay ? after.day : before.day
    edits.push({ start: before.dayIndex, old: before.day, replacement: [!before.clock && clock, day].filter(Boolean).join(' ') })
  }
  let updated = text
  for (const { start, old, replacement } of edits.sort((a, b) => b.start - a.start)) {
    const left = updated.slice(0, start)
    const right = updated.slice(start + old.length)
    updated = (replacement ? left + replacement : left.trimEnd()) + right
  }
  const extra = [!before.clock && !before.day && clock, changeDay && !before.day && after.day].filter(Boolean).join(' ')
  return extra ? updated.trim().replace(/([.!?…]*)$/u, ' ' + extra + '$1') : updated.trim()
}

export function deadlineQuestion(row: Row, text: string): string {
  const previous = row.versions.find(v => v.kind === 'task' && v.text === text && v.question)
  if (previous) return previous.question
  const { item } = row
  const generated = text === item.text || item.conflict?.options.some(o => o.text === text)
  return generated && item.conflict ? item.conflict.question : 'К какому сроку нужно выполнить задачу?'
}

export function choose(row: Row, index: number): Row {
  const { item } = row
  const current = row.versions[0]
  if (!item.conflict || current.kind !== 'task' || row.draft || row.excluded) return row
  const option = item.conflict.options[index]
  if (!option && index !== -1) return row
  if (!option && current.question) return resolveCheck(row)
  const text = withDeadline(current.text, item, option?.text ?? item.text)
  const next = save(row, { text, kind: 'task', question: option ? '' : deadlineQuestion(row, text) })
  if (option || next === row) return next
  return { ...next, versions: [{ ...next.versions[0], checked: true }, ...next.versions.slice(1)] }
}

export function toggleSplit(row: Row): Row {
  // Keep the edits to both versions when switching back and forth.
  const parts = row.parts ?? row.item.conflict?.split.map(createRow)
  return parts?.length ? { ...row, separated: !row.separated, parts } : row
}

export function activeRows(rows: Row[]): Row[] {
  return rows.flatMap(row => row.separated && row.parts ? row.parts : [row])
}

const calendar = new Intl.DateTimeFormat('ru-RU', { timeZone: 'UTC', day: 'numeric', month: 'long' })

function groupContent(rows: Row[]) {
  const groups: Record<ItemKind, string[]> = { decision: [], task: [], question: [] }
  for (const row of activeRows(rows)) {
    if (row.excluded) continue
    const { text, kind, question } = row.draft ?? row.versions[0]
    if (!text.trim()) continue
    const inline = new Set(row.item.links.length ? extractLinks(text).links : [])
    const links = [...new Set(row.item.links)].filter(link => !inline.has(link))
    groups[kind].push([text.trim(), ...links].join(' '))
    if (kind === 'task' && question.trim()) groups.question.push(question.trim())
  }

  return groups
}

export function messageText(rows: Row[], title: string, date: string): string {
  const groups = groupContent(rows)
  function section(kind: ItemKind, label: string) {
    const lines = groups[kind]
    if (!lines.length) return ''
    if (lines.length === 1 && kind !== 'question') return lines[0]
    return [label, ...lines.map(line => '• ' + line)].join('\n')
  }
  const body = [
    section('decision', 'Решили'),
    section('task', 'Задачи'),
    section('question', 'Нужно уточнить'),
  ].filter(Boolean).join('\n\n')
  if (!title.trim() || !body) return body
  const day = date ? calendar.format(new Date(date + 'T00:00:00Z')) : ''
  return [title.trim(), day].filter(Boolean).join(' · ') + '\n\n' + body
}

const longDate = new Intl.DateTimeFormat('ru-RU', { timeZone: 'UTC', day: 'numeric', month: 'long', year: 'numeric' })

export function protocolText(rows: Row[], title: string, date: string): string {
  const groups = groupContent(rows)
  const sections = [
    ['Решения', ...groups.decision],
    ['Задачи', ...groups.task],
    ['Открытые вопросы', ...groups.question],
  ].filter(section => section.length > 1)
  if (!sections.length) return ''
  const day = date ? longDate.format(new Date(date + 'T00:00:00Z')).replace(/ г\.$/u, '') : ''
  const heading = [title.trim() || 'Протокол встречи', day].filter(Boolean).join(' · ')
  return [heading, ...sections.map(([label, ...lines]) => [
    label, ...lines.map(line => '• ' + line),
  ].join('\n'))].join('\n\n')
}
