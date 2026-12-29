import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  analyzeDraft, durationLabel, emptyDraft, recordingSlot, recordingsFor, removeSource, timestampSeconds,
  withTranscript, type Draft,
} from '../src/input/draft.ts'
import { choose, createRow, newRow, protocolText, save } from '../src/review/message.ts'

const recording = new File(['sample'], 'запись.wav', { type: 'audio/wav' })
const transcript = {
  duration: 3700.3,
  text: '[00:00] Решили запустить сайт в пятницу.\n[00:04] Анна подготовит отчёт завтра.\n[01:01:38] Кто проверит макет?',
}

function upload(draft: Draft, preferred: number) {
  return withTranscript(draft, { file: recording, index: recordingSlot(draft, preferred) }, transcript)
}

test('запись занимает свободное место, заметки и дата остаются в черновике', () => {
  const draft = { materials: ['Только по списку ожидания.'], date: '2026-03-12', title: 'Пилот' }
  const combined = upload(draft, 0)
  assert.deepEqual(combined.materials, [...draft.materials, transcript.text])
  assert.deepEqual(recordingsFor(combined), [undefined, { file: recording, duration: transcript.duration }])
  assert.deepEqual(analyzeDraft(combined), { materials: combined.materials, date: draft.date })
  assert.equal(combined.title, draft.title)
  assert.equal(draft.materials.length, 1)
  assert.equal(recordingSlot(combined, 0), 0)
  assert.equal(recordingSlot(combined, 1), 1)
})

test('пустая первая колонка не меняет связь меток со звуковой дорожкой', () => {
  const second = upload({ ...emptyDraft, materials: ['  ', ''] }, 1)
  assert.deepEqual(analyzeDraft(second), { materials: [transcript.text], date: undefined })
  assert.equal(recordingsFor(second)[0]?.file, recording)
  const onlyAudio = removeSource(second, 0)
  assert.equal(recordingsFor(onlyAudio)[0]?.file, recording)
  assert.deepEqual(removeSource(onlyAudio, 0).materials, [''])
  assert.deepEqual(recordingsFor(removeSource(second, 1)), [])
})

test('две записи после снятия одной сохраняют правильный файл', () => {
  const first = upload(emptyDraft, 0)
  const file = new File(['second'], 'другая.wav')
  const both = withTranscript(first, { file, index: 1 }, { text: '[00:00] Кто сообщит?', duration: 1 })
  assert.deepEqual(recordingsFor(both).map(item => item?.file.name), ['запись.wav', 'другая.wav'])
  assert.equal(recordingsFor(removeSource(both, 0))[0]?.file, file)
  assert.equal(recordingsFor(removeSource(both, 1))[0]?.file, recording)
})

test('позиция воспроизведения учитывает час и начало записи', () => {
  assert.equal(timestampSeconds('00:00'), 0)
  assert.equal(timestampSeconds('05:13'), 313)
  assert.equal(timestampSeconds('01:01:38'), 3698)
  assert.equal(durationLabel(transcript.duration), '01:01:40')
  assert.equal(durationLabel(59.8), '01:00')
})

test('TXT содержит заголовки всех непустых разделов и только выбранный срок', () => {
  const decision = save(newRow('a'), { kind: 'decision', text: 'Открываем бету.', question: '' })
  const task = createRow({
    id: 'b', kind: 'task', links: ['https://example.org/form'], text: 'Саша подготовит письмо.', sources: [],
    conflict: {
      question: 'К какому часу?', split: [],
      options: [{ label: '16:00', text: 'Саша подготовит письмо к 16:00.' }, { label: '17:00', text: 'Саша подготовит письмо к 17:00.' }],
    },
  })
  const initial = protocolText([decision, task], '', '')
  assert.equal(initial, [
    'Протокол встречи', 'Решения\n• Открываем бету.', 'Задачи\n• Саша подготовит письмо. https://example.org/form',
    'Открытые вопросы\n• К какому часу?',
  ].join('\n\n'))
  const updated = protocolText([{ ...decision, excluded: true }, choose(task, 1)], 'Бета', '2026-03-12')
  assert.equal(updated, 'Бета · 12 марта 2026\n\nЗадачи\n• Саша подготовит письмо к 17:00. https://example.org/form')
  assert.equal(protocolText([], 'Бета', '2026-03-12'), '')
})
