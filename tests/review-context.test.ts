import test from 'node:test'
import assert from 'node:assert/strict'
import { analyze, parseSources } from '../src/engine/index.ts'
import { example, labelsFor } from '../src/input/draft.ts'
import { meetingDetails, optionSource, primarySource } from '../src/review/context.ts'

const rows = analyze(example)
const labels = labelsFor(example.materials)

test('без записи и даты в шапке только реальные источники', () => {
  const plain = meetingDetails(['Заметки'], [], '')
  assert.deepEqual(plain.metadata, ['Заметки'])
  const demo = meetingDetails(labels, [], example.date)
  assert.deepEqual(demo.metadata, ['12 марта', 'Заметки и расшифровка'])
  const recording = { file: new File([], 'пример.wav'), duration: 3700.1 }
  assert.deepEqual(meetingDetails(labels, [undefined, recording], '').metadata, ['01:01:40', 'Заметки и запись'])
  assert.deepEqual(meetingDetails(['Расшифровка'], [{ ...recording, duration: 32.8 }], '').metadata, ['00:32', 'Запись'])
  assert.deepEqual(meetingDetails(labels, [recording, recording], '').materialNames, ['Запись 1', 'Запись 2'])
})

test('на кнопке цитат у решения стоит метка подтверждения, у вопроса первая реплика', () => {
  assert.equal(primarySource(rows.find(item => item.kind === 'decision')!)?.at, '02:10')
  assert.equal(primarySource(rows.find(item => item.kind === 'question')!)?.at, '03:08')
  const notesOnly = analyze({ materials: [example.materials[0]] })
  assert.equal(primarySource(notesOnly.find(item => item.kind === 'task')!)?.line, 2)
  assert.equal(primarySource({ ...rows[0], sources: [] }), undefined)
})

test('варианты срока ведут к своим источникам даже при обратном порядке', () => {
  const task = rows.find(item => item.conflict)!
  assert.equal(primarySource(task)?.at, '02:47')
  assert.deepEqual(task.conflict?.options.map((option, i) => [option.label, optionSource(task, i, labels)]),
    [['16:00', 'заметки'], ['17:00', 'расшифровка']])
  const materials = [...example.materials].reverse()
  const reversed = analyze({ materials, date: example.date }).find(item => item.conflict)!
  const index = reversed.conflict!.options.findIndex(option => option.label === '16:00')
  assert.equal(optionSource(reversed, index, labelsFor(materials)), 'заметки')
})

test('в исходных материалах остаются контекст и исходная нумерация после пропусков', () => {
  const lines = parseSources({ materials: ['Привет!\n\nФорма?', example.materials[1]] })
  assert.deepEqual(lines.slice(0, 2).map(line => [line.line, line.text]), [[1, 'Привет!'], [3, 'Форма?']])
  assert.equal(lines.at(-1)?.speaker, 'Илья')
  assert.equal(lines.at(-1)?.at, '03:21')
})
