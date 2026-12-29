import assert from 'node:assert/strict'
import { test } from 'node:test'
import { analyze } from '../src/engine/index.ts'
import { activeRows, choose, createRow, messageText, newRow, save, toggleSplit, undo, type Row } from '../src/review/message.ts'
import meeting from './fixtures/meeting.json' with { type: 'json' }

const notes = meeting.notes.map(line => line.text).join('\n')
const talk = meeting.transcript.map(line => line.at + ' ' + line.speaker + ': ' + line.text).join('\n')
const rows = analyze({ materials: [notes, talk], date: meeting.date }).map(createRow)
const task = rows.find(row => row.item.conflict)!
const form = rows.find(row => row.item.links.length)!
const decision = rows.find(row => row.item.kind === 'decision')!
const copy = (items: Row[]) => messageText(items, meeting.title, meeting.date)

test('оба источника без выбора дают вопрос, одно решение и ссылку', () => {
  const text = copy(rows)
  assert.equal(text.match(/Запуск беты/g)?.length, 1)
  assert.match(text, /^Запуск беты · 12 марта\n\n/)
  assert.match(text, /13 марта/)
  assert.match(text, /Саша.+12 марта/)
  assert.match(text, /Нужно уточнить\n• Саша, .+\?\n• .+\? https:\/\/example.org\/form$/)
  assert.doesNotMatch(text, /Илья|16:00|17:00|02:47|Ваша правка/)
})

test('выбор срока и отмена не меняют исходные цитаты', () => {
  const before = structuredClone(task)
  const selected = choose(task, 1)
  assert.equal(copy([selected]).match(/17:00/g)?.length, 1)
  assert.doesNotMatch(copy([selected]), /16:00|Нужно уточнить/)
  assert.equal(copy([undo(selected)]), copy([task]))
  assert.equal(copy([choose(selected, -1)]), copy([task]))
  assert.deepEqual(selected.item.sources, before.item.sources)
  assert.deepEqual(task, before)
})

test('повторный выбор «Оставить вопрос» не стирает ручные изменения', () => {
  const edited = save(task, { kind: 'task', text: 'Саша уточнит текст.', question: 'К какому часу?' })
  assert.equal(copy([choose(edited, -1)]), copy([edited]))
})

test('разделение сохраняет независимые правки и общий вариант', () => {
  const selected = choose(task, 1)
  const split = toggleSplit(selected)
  const [a, b] = activeRows([split])
  assert.match(copy([split]), /16:00[\s\S]+17:00/)
  assert.equal(a.item.sources.length, 1)
  assert.equal(b.item.sources.length, 1)
  const first = save(a, { ...a.versions[0], text: 'Уточнить адрес.' })
  const edited = { ...split, parts: [first, { ...b, excluded: true }] }
  assert.equal(copy([edited]), 'Запуск беты · 12 марта\n\nУточнить адрес.')
  const combined = toggleSplit(edited)
  assert.equal(copy([combined]), copy([selected]))
  assert.equal(copy([toggleSplit(combined)]), copy([edited]))
})

test('после исключения пропадают и вопрос о сроке, и пустые разделы', () => {
  assert.equal(copy([{ ...task, excluded: true }]), '')
  assert.equal(copy([decision, { ...task, excluded: true }]), copy([decision]))
  assert.equal(messageText([decision], '', meeting.date), decision.item.text)
  assert.equal(messageText([decision], meeting.title, ''), meeting.title + '\n\n' + decision.item.text)
})

test('справочные фрагменты попадут в текст только после включения вручную', () => {
  const extra = createRow({ ...form.item, excludedByDefault: true })
  assert.equal(copy([decision, extra]), copy([decision]))
  assert.equal(copy([decision, { ...extra, excluded: false }]), copy([decision, form]))
})

test('смена категории и правка ссылки обратимы, исходная ссылка не дублируется', () => {
  const changed = save(form, { text: 'Сохранили форму https://example.org/form', kind: 'decision', question: '' })
  assert.equal(messageText([changed], '', ''), changed.versions[0].text)
  assert.equal(copy([undo(changed)]), copy([form]))
  const edited = save(task, { kind: 'question', text: 'Что с письмом?', question: task.versions[0].question })
  assert.equal(messageText([edited], '', ''), 'Нужно уточнить\n• Что с письмом?')
})

test('свой пункт без источника и незавершённая правка', () => {
  const added = newRow('new')
  assert.equal(copy([added]), '')
  const line = { kind: 'task' as const, text: 'Позвонить в офис.', question: '' }
  assert.equal(messageText([{ ...added, draft: line }], '', ''), line.text)
  const stored = save(added, line)
  assert.deepEqual(stored.item.sources, [])
  assert.equal(stored.draft, undefined)
  assert.equal(copy([undo(stored)]), copy([stored]))
  assert.equal(copy([save(stored, { ...line, text: ' ' })]), copy([stored]))
})
