import test from 'node:test'
import assert from 'node:assert/strict'
import { analyze } from '../src/engine/index.ts'
import { analyzeDraft, example, namesFor, recordingsFor, removeSource } from '../src/input/draft.ts'
import { historyRecord, readProtocol, type Session } from '../src/history/protocol.ts'
import { choose, createRow, messageText, newRow, protocolText, save, toggleSplit } from '../src/review/message.ts'

function meeting(): Session {
  const input = analyzeDraft(example)
  return { id: '90b8a149-1ffe-40d1-ae8a-7fd07c0feb5e', title: example.title, input, revision: 1,
    rows: analyze(input).map(createRow), recordings: [], recordingNames: [] }
}

test('Протокол и сообщение сохраняют выбор, ручной пункт, исключение и обе цитаты', () => {
  const session = meeting()
  const target = session.rows.findIndex(row => row.item.conflict)
  const original = session.rows[target]
  const option = original.item.conflict!.options.findIndex(o => o.label === '17:00')
  session.rows[target] = choose(original, option)
  session.rows[0] = { ...session.rows[0], excluded: true }
  session.rows.push(save(newRow('1'), { kind: 'task', text: 'Анна подготовит отчёт', question: 'Когда?' }))
  const record = historyRecord(session)
  assert.equal(record.date, example.date)
  const reopened = readProtocol(record.payload)
  assert.deepEqual(reopened.rows[target].item.sources, original.item.sources)
  assert.equal(reopened.rows[target].versions.length, 2)
  assert.equal(reopened.rows[0].excluded, true)
  for (const format of [protocolText, messageText]) {
    const body = format(reopened.rows, reopened.title, reopened.input.date!)
    assert.equal(body, format(session.rows, session.title, session.input.date!))
    assert.match(body, /17:00/)
    assert.doesNotMatch(body, /16:00/)
    assert.match(body, /Анна подготовит отчёт/)
  }
})

test('Остаются раздельные задачи, черновик правки и отмена выбора', () => {
  const session = meeting()
  const index = session.rows.findIndex(row => row.item.conflict)
  const split = toggleSplit(session.rows[index])
  const part = split.parts![0]
  split.parts![0] = { ...part, draft: { ...part.versions[0], text: 'Частичная правка' } }
  session.rows[index] = split
  const reopened = readProtocol(historyRecord(session).payload)
  assert.deepEqual(reopened.rows[index].parts?.[0].draft, split.parts![0].draft)
  assert.equal(reopened.rows[index].separated, true)
  assert.equal(toggleSplit(reopened.rows[index]).separated, false)
})

test('Для записи остаются имя и расшифровка без файла и адресов воспроизведения', () => {
  const input = { materials: ['[00:02] Решили запустить сайт в пятницу.\n[00:05] Анна подготовит отчёт завтра.'] }
  const file = new File(['secret audio bytes'], 'Созвон 1.m4a')
  const session = { ...meeting(), title: '', input, rows: analyze(input).map(createRow),
    recordings: [{ file, duration: 10 }], recordingNames: [file.name] }
  const record = historyRecord(session)
  assert.equal(record.title, 'Созвон 1')
  assert.equal(record.date, '')
  assert.doesNotMatch(record.payload, /secret audio bytes|blob:|"recordings"|"file"/)
  const reopened = readProtocol(record.payload)
  assert.deepEqual(reopened.input, input)
  assert.equal(reopened.rows[0].item.sources[0].at, '00:02')
  assert.deepEqual(reopened.recordings, [])
  assert.deepEqual(reopened.recordingNames, [file.name])
})

test('Звук второй записи остаётся с её расшифровкой при удалении заметок', () => {
  const session = meeting()
  const file = new File(['secret audio bytes'], 'Созвон 2.mp4')
  const ref = { id: '508a61ca-f213-4bdb-b7a1-ef31f118e9c2', duration: 182.3 }
  session.recordings[1] = { file, audioId: ref.id, duration: ref.duration }
  session.recordingNames = ['', file.name]
  const { payload } = historyRecord(session)
  assert.doesNotMatch(payload, /secret audio bytes|blob:|"recordings"|"file"/)
  assert.deepEqual(JSON.parse(payload).audio, [null, ref])
  const restored = readProtocol(payload)
  const draft = removeSource({ ...example, recordings: restored.recordings,
    recordingNames: restored.recordingNames }, 0)
  assert.deepEqual(namesFor(draft), [file.name])
  const input = analyzeDraft(draft)
  const next = historyRecord({ ...session, input, rows: analyze(input).map(createRow),
    recordingNames: namesFor(draft), recordings: recordingsFor(draft) })
  assert.deepEqual(JSON.parse(next.payload).audio, [ref])
  assert.deepEqual(readProtocol(next.payload).recordings[0],
    { file: { name: file.name }, duration: ref.duration, audioId: ref.id })
})

test('Повреждённые ссылки на звук не подменяют сохранённые материалы', () => {
  const item = JSON.parse(historyRecord(meeting()).payload)
  item.recordingNames = ['', 'Созвон.m4a']
  const ref = { id: '508a61ca-f213-4bdb-b7a1-ef31f118e9c2', duration: 182.3 }
  for (const audio of [[ref], [ref, null], [null, { ...ref, duration: -1 }], [null, { ...ref, id: '/tmp/a' }]]) {
    assert.throws(() => readProtocol(JSON.stringify({ ...item, audio })))
  }
})

test('Повреждённую или более новую запись нельзя открыть вместо текущей встречи', () => {
  const saved = JSON.parse(historyRecord(meeting()).payload)
  assert.throws(() => readProtocol('not json'))
  assert.throws(() => readProtocol(JSON.stringify({ ...saved, version: 2 })))
  assert.throws(() => readProtocol(JSON.stringify({ ...saved, input: { ...saved.input, date: '2026-02-31' } })))
  saved.rows[0].versions = []
  assert.throws(() => readProtocol(JSON.stringify(saved)))
})
