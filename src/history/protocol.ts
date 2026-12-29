import type { MeetingInput, ReviewItem, Source } from '../engine/types.ts'
import type { Recording } from '../input/draft.ts'
import { activeRows, type Content, type Row } from '../review/message.ts'

// Never persist File objects, playback URLs, presentation state or absolute paths.
export interface Protocol {
  input: MeetingInput
  title: string
  rows: Row[]
  recordingNames: string[]
  recordings: (Recording | undefined)[]
}

export interface Session extends Protocol {
  id: string
  revision: number
}

function excerpt(value: string, limit: number) {
  const clean = value.trim().replace(/\s+/gu, ' ')
  const letters = Array.from(clean)
  return letters.length <= limit ? clean : letters.slice(0, limit - 1).join('') + '…'
}

export function historyRecord({ id, title, input, rows, recordingNames, recordings }: Session) {
  const refs = input.materials.map((_, index) => {
    const source = recordings[index]
    return source?.audioId ? { id: source.audioId, duration: source.duration } : null
  })
  const audio = refs.some(Boolean) ? refs : undefined
  const sections = activeRows(rows).filter(row => !row.excluded && row.versions[0].text.trim())
  const first = sections[0]?.versions[0].text || input.materials[0]
  const file = recordingNames.find(Boolean)?.replace(/\.[^.]+$/, '')
  const label = title || excerpt(file || first, 72) || 'Встреча без названия'
  const preview = sections.slice(title || file ? 0 : 1, 5).map(row => row.versions[0].text).join(' ')
  return {
    id,
    title: label,
    date: input.date ?? '',
    preview: excerpt(preview || (first !== label ? first : 'Протокол встречи'), 220),
    payload: JSON.stringify({ version: 1, title, input, rows, recordingNames, audio }),
  }
}

function isText(value: unknown): value is string { return typeof value === 'string' }
function isKind(kind: unknown) { return kind === 'task' || kind === 'question' || kind === 'decision' }
function isFlag(value: unknown) { return value === undefined || typeof value === 'boolean' }
function isContent(value: Content) {
  return !!value && isKind(value.kind) && isText(value.text) && isText(value.question) && isFlag(value.checked)
}

function isSource(source: Source, count: number) {
  return !!source && isText(source.text) &&
    Number.isInteger(source.material) && source.material >= 0 && source.material < count &&
    Number.isInteger(source.line) && source.line > 0 &&
    (source.at === undefined || isText(source.at)) && (source.speaker === undefined || isText(source.speaker))
}

function isItem(item: ReviewItem, count: number, part: boolean): boolean {
  if (!item || !isText(item.id) || !isKind(item.kind) || !isText(item.text) || !isFlag(item.excludedByDefault) ||
      !Array.isArray(item.links) || !item.links.every(isText) ||
      !Array.isArray(item.sources) || !item.sources.every(s => isSource(s, count))) return false
  const { conflict, review } = item
  if (review !== undefined) {
    if (!review || conflict !== undefined || !['cancel', 'time', 'owner'].includes(review.type) ||
        !isText(review.summary) || !Array.isArray(review.options) ||
        !review.options.every(o => o && isText(o.label) && isKind(o.kind) && isText(o.text))) return false
  }
  return conflict === undefined || (!part && !!conflict && isText(conflict.question) &&
    Array.isArray(conflict.options) && conflict.options.every(o => o && isText(o.label) && isText(o.text)) &&
    Array.isArray(conflict.split) && conflict.split.every(i => isItem(i, count, true)))
}

function isRow(row: Row, count: number, part = false): boolean {
  return !!row && isItem(row.item, count, part) && Array.isArray(row.versions) && row.versions.length > 0 &&
    row.versions.every(isContent) && (row.draft === undefined || isContent(row.draft)) &&
    isFlag(row.excluded) && isFlag(row.added) && isFlag(row.separated) &&
    (row.parts === undefined ? !row.separated :
      !part && Array.isArray(row.parts) && row.parts.length > 0 && row.parts.every(p => isRow(p, count, true)))
}

// Validate a stored document before replacing the user's current meeting.
// A future schema or a damaged record must never be resaved as an empty protocol.
export function readProtocol(payload: string): Protocol {
  const { version, title, input, rows, recordingNames, audio } = JSON.parse(payload) as Protocol & {
    version: number; audio?: ({ id: string; duration: number } | null)[]
  }
  const sources = input?.materials
  const date = input?.date
  if (version !== 1 || !isText(title) || !Array.isArray(sources) || !sources.length || sources.length > 2 ||
      !sources.every(isText) || !Array.isArray(rows) || !rows.every(row => isRow(row, sources.length)) ||
      !Array.isArray(recordingNames) || !recordingNames.every(isText) || recordingNames.length > sources.length ||
      (date !== undefined && (!isText(date) || !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
        new Date(date + 'T00:00:00Z').toISOString().slice(0, 10) !== date))) {
    throw new Error('invalid')
  }
  if (audio !== undefined && (!Array.isArray(audio) || audio.length !== sources.length)) throw new Error('invalid')
  const recordings = (audio ?? []).map((ref, index) => {
    if (ref === null) return undefined
    if (!isText(ref?.id) || !/^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i.test(ref.id) ||
        !Number.isFinite(ref.duration) || ref.duration <= 0 || !recordingNames[index]) throw new Error('invalid')
    return { file: { name: recordingNames[index] }, duration: ref.duration, audioId: ref.id }
  })
  return { title, input, rows, recordingNames, recordings }
}
