import meeting from '../../tests/fixtures/meeting.json' with { type: 'json' }
import type { MeetingInput } from '../engine/types.ts'
import type { AudioProgress, Transcript } from '../audio.ts'

export type Recording = { file: File | { name: string }; duration: number; audioId?: string }
export type RecordingJob = { file: File; index: number }
export type RecordingState = RecordingJob & (
  | { progress: AudioProgress | { stage: 'analyze'; percent: 0 } }
  | { error: string }
  | { cancelled: true }
)

export interface Draft {
  title: string
  date: string
  materials: string[]
  recordings?: (Recording | undefined)[]
  // Old meetings store the original file name even when the audio is not present.
  recordingNames?: string[]
}

export const emptyDraft: Draft = { title: '', date: '', materials: [''] }
export const example: Draft = {
  title: meeting.title,
  date: meeting.date,
  materials: [
    meeting.notes.map(line => line.text).join('\n'),
    meeting.transcript.map(line => line.at + ' ' + line.speaker + ': ' + line.text).join('\n'),
  ],
}
export const maxLength = 100_000

// Keep notes in place and use a free column before asking to replace anything.
export function recordingSlot(draft: Draft, index: number) {
  const { materials } = draft
  if (!materials[index]?.trim() && index <= materials.length && index < 2) return index
  const free = materials.findIndex(text => !text.trim())
  if (free >= 0) return free
  return materials.length < 2 ? materials.length : index
}

export function withTranscript(draft: Draft, job: RecordingJob, result: Transcript): Draft {
  const materials = [...draft.materials]
  const recordings = [...(draft.recordings ?? [])]
  materials[job.index] = result.text
  recordings[job.index] = { file: job.file, duration: result.duration, ...(result.audioId && { audioId: result.audioId }) }
  return { ...draft, materials, recordings }
}

export function removeSource(draft: Draft, index: number): Draft {
  const materials = draft.materials.filter((_, n) => n !== index)
  // Map first to retain the slot of text-only sources in a sparse array.
  const recordings = draft.materials.map((_, n) => draft.recordings?.[n]).filter((_, n) => n !== index)
  const recordingNames = draft.recordingNames?.filter((_, n) => n !== index)
  return { ...draft, materials: materials.length ? materials : [''], recordings, recordingNames }
}

export function namesFor(draft: Draft) {
  return draft.materials.flatMap((text, index) => text.trim()
    ? [draft.recordings?.[index]?.file.name || draft.recordingNames?.[index] || ''] : [])
}

export function recordingsFor(draft: Draft) {
  return draft.materials.flatMap((text, index) => text.trim() ? [draft.recordings?.[index]] : [])
}

export function durationLabel(seconds: number) {
  const rounded = Math.round(seconds)
  const parts = [Math.floor(rounded / 60) % 60, rounded % 60]
  if (rounded >= 3600) parts.unshift(Math.floor(rounded / 3600))
  return parts.map(part => String(part).padStart(2, '0')).join(':')
}

export function timestampSeconds(at: string): number {
  return at.split(':').reduce((seconds, value) => seconds * 60 + Number(value), 0)
}

export function analyzeDraft(draft: Draft): MeetingInput {
  return { materials: draft.materials.filter(text => text.trim()), date: draft.date || undefined }
}

export function unchanged(a: MeetingInput, b: MeetingInput) {
  return a.date === b.date && a.materials.length === b.materials.length &&
    a.materials.every((text, index) => text === b.materials[index])
}

export function labelsFor(materials: string[]): string[] {
  const labels = materials.map(text => {
    if (/^\s*[[\(]?\d{1,2}:\d\d(?::\d\d)?[)\]]?\s+/mu.test(text)) return 'Расшифровка'
    if (/^\s*[\p{Lu}][\p{L}.-]+(?:\s+[\p{Lu}][\p{L}.-]+)?\s*:\s*Я\s+/mu.test(text)) return 'Переписка'
    return 'Заметки'
  })
  return labels.map((label, index) => labels.length > 1 && labels[0] === labels[1] ? label + ' ' + (index + 1) : label)
}

export function hasContent(draft: Draft) {
  return !!(draft.title.trim() || draft.date || draft.materials.some(t => t.trim()))
}
