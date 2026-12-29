import { test } from 'node:test'
import assert from 'node:assert/strict'
import { analyze } from '../src/engine/index.ts'
import { historyRecord, readProtocol } from '../src/history/protocol.ts'
import { activeRows, choose, createRow, messageText, newRow, pendingCheck, protocolText, resolveCheck,
  save, selectedOption, toggleSplit, undo, type Row } from '../src/review/message.ts'
import { applyRebuild, prepareRebuild } from '../src/review/rebuild.ts'
import { example } from '../src/input/draft.ts'

const [notes, talk] = example.materials
const analyzeSample = (materials = example.materials) => analyze({ materials, date: example.date })
const initial = analyzeSample().map(createRow)
const task = initial.find(row => row.item.conflict)!
const edit = (row: Row, text: string, question = '') => save(row, { text, kind: 'task', question })
const chat = (rows: Row[]) => messageText(rows, '', '')
const asFile = (rows: Row[]) => protocolText(rows, '', '')

test('Переносы строк обновляют цитаты и сохраняют выбор, ручные пункты, исключение и черновик', () => {
  const previous = initial.map(row => row === task ? choose(row, 1) : row.item.links.length ? { ...row, excluded: true } :
    { ...row, draft: { ...row.versions[0], text: 'Неоконченная правка' } })
  previous.push(edit(newRow('1'), 'Проверить список.'), newRow('2'))
  const plan = prepareRebuild(previous, analyzeSample(['\n' + notes.replace('Саша —', 'Саша    —') + '  ', '\n' + talk]))
  assert.deepEqual(plan.choices, [])
  assert.equal(chat(plan.rows), chat(previous))
  assert.equal(asFile(plan.rows), asFile(previous))
  const rebased = plan.rows.find(row => row.item.conflict)!
  assert.equal(selectedOption(rebased), 1)
  assert.equal(rebased.item.sources[0].line, task.item.sources[0].line + 1)
  assert.match(rebased.item.sources[0].text, /Саша    —/)
  assert.equal(plan.rows.at(-1)?.draft?.text, '')
  assert.ok(plan.rows.find(row => row.item.links.length)?.excluded)
  assert.match(chat(plan.rows), /Неоконченная правка/)
})

test('У разделённых задач переезжают правки и обе независимые ссылки на новые строки', () => {
  const split = toggleSplit(task)
  const [a, b] = activeRows([split])
  const edited = { ...split, parts: [edit(a, 'Свой текст.'), { ...b, excluded: true }] }
  const plan = prepareRebuild([edited], analyzeSample(['\n' + notes, '\n' + talk]))
  assert.deepEqual(plan.choices, [])
  const pair = plan.rows.find(row => row.separated)!
  assert.equal(chat([pair]), 'Свой текст.')
  assert.deepEqual(pair.parts?.map(p => p.item.sources[0].line), [a, b].map(p => p.item.sources[0].line + 1))
})

test('Смена времени требует выбора, сохраняет свежие цитаты и позволяет отменить старую формулировку', () => {
  const original = edit(choose(task, 1), 'Лена отправит письмо к 17:00 12 марта.')
  const plan = prepareRebuild([original], analyzeSample([notes, talk.replace('пяти', 'шести')]))
  assert.equal(plan.choices.length, 1)
  const index = plan.choices[0].target!
  assert.ok(Number.isInteger(index))
  const keep = applyRebuild(plan, new Set([0]))[index]
  assert.equal(chat([keep]), chat([original]))
  assert.match(keep.item.sources[1].text, /шести/)
  assert.equal(pendingCheck(keep), undefined)
  const updated = applyRebuild(plan, new Set())[index]
  assert.equal(chat([updated]), chat([undo(keep)]))
  assert.match(pendingCheck(updated)!, /18:00/)
  assert.doesNotMatch(chat([updated]), /Лена|17:00/)
})

test('Пункт с удалённым источником можно сохранить отдельно, без чужой цитаты и совпадений по номеру строки', () => {
  const own = edit(task, 'Письмо пока не отправлять.')
  const plan = prepareRebuild([own, edit(newRow('7'), 'Уточнить адрес.')], analyzeSample(['Лиза проверит макет.']))
  assert.equal(plan.choices[0].target, undefined)
  const kept = applyRebuild(plan, new Set([0]))
  assert.equal(kept[0].item.sources[0].text, 'Лиза проверит макет.')
  assert.equal(kept[2].item.id, '8')
  assert.equal(kept[2].added, true)
  assert.deepEqual(kept[2].item.sources, [])
  assert.match(chat(kept), /Письмо пока не отправлять/)
  assert.doesNotMatch(chat(applyRebuild(plan, new Set())), /Письмо/)
})

test('Выбор часа не подменяет имя, категорию, авторский вопрос или время в названии, встрече и ссылке', () => {
  const question = 'Когда Лена успеет?'
  for (const prefix of [
    'Лена подготовит письмо с темой „Лекция в 11:00“',
    'Лена подготовит письмо с темой «Лекция в 11:00»',
    'Лена подготовит письмо для участников встречи в 10:00',
    'Лена подготовит письмо https://example.org/12.03/16:00',
  ]) {
    const mine = edit(task, prefix + ' 12 марта.', question)
    const result = choose(choose(mine, 0), 1)
    assert.equal(chat([result]), prefix + ' к 17:00 12 марта.')
    assert.equal(selectedOption(result), 1)
    assert.equal(chat([choose(result, -1)]), chat([mine]))
    assert.doesNotMatch(chat([result]), /Саша/)
  }
  const changed = save(task, { kind: 'question', text: 'Что с макетом?', question: '' })
  assert.equal(choose(changed, 0), changed)
  assert.equal(pendingCheck(changed), undefined)
  assert.ok(pendingCheck(undo(changed)))
})

test('Выбор разных дат и часов меняет только срок, сама правка не исчезает', () => {
  const conflict = analyzeSample([notes, talk.replaceAll('сегодня', 'завтра')]).map(createRow).find(r => r.item.conflict)!
  const edited = edit(conflict, 'Лена уточнит состав получателей.', 'К какой дате?')
  const chosen = choose(choose(edited, 1), 0)
  assert.equal(chat([chosen]), 'Лена уточнит состав получателей к 16:00 12 марта.')
  assert.equal(chat([choose(chosen, -1)]), chat([edited]))
})

test('История читает старый формат, проверяет новые поля и сохраняет подтверждение вместе с отменой', () => {
  const approved = initial.map(row => resolveCheck(row))
  const { payload } = historyRecord({ id: 'test', revision: 1, title: '', input: example,
    rows: approved, recordings: [], recordingNames: [] })
  const restored = readProtocol(payload).rows
  assert.ok(restored.every(row => !pendingCheck(row)))
  assert.equal(restored.filter(row => pendingCheck(undo(row))).length, 2)
  const owner = restored.find(row => row.item.review?.type === 'owner')!
  const old = JSON.parse(payload)
  old.rows = initial.map(row => ({ ...row, item: { ...row.item, review: undefined } }))
  assert.equal(chat(readProtocol(JSON.stringify(old)).rows), chat(initial))
  const damaged = (row: unknown) => JSON.stringify({ ...old, rows: [row] })
  assert.throws(() => readProtocol(damaged({ ...owner, versions: [{ ...owner.versions[0], checked: 1 }] })))
  assert.throws(() => readProtocol(damaged({ ...owner, item: { ...owner.item, review: { type: 'wrong' } } })))
})

test('При замене исполнителя в материалах прежнее исключение показывается для сравнения', () => {
  const [before] = analyzeSample(['Лиза проверит макет к 17:00.']).map(createRow)
  const plan = prepareRebuild([{ ...before, excluded: true }], analyzeSample(['Иван проверит макет к 17:00.']))
  assert.equal(plan.choices[0].target, 0)
  assert.equal(chat(applyRebuild(plan, new Set([0]))), '')
  assert.match(chat(applyRebuild(plan, new Set())), /Иван проверит макет/)
})

test('Один час без предлога в конце своего текста заменяется без дубля', () => {
  const row = edit(task, 'Лена подготовит письмо 15:45 12 марта.')
  assert.equal(chat([choose(row, 1)]), 'Лена подготовит письмо к 17:00 12 марта.')
})
