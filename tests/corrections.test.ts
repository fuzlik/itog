import { test } from 'node:test'
import assert from 'node:assert/strict'
import { analyze, parseSources, type ReviewItem } from '../src/engine/index.ts'
import { createRow, messageText, protocolText } from '../src/review/message.ts'
import fixture from './fixtures/meeting.json' with { type: 'json' }

function copies(items: ReviewItem[]) {
  const rows = items.map(createRow)
  return [messageText(rows, '', ''), protocolText(rows, '', '')]
}

const recording = [
  '[00:00] Анна отправит договор клиенту',
  '[00:03] Стоп. договор пока не отправляем',
  '[00:06] Игорь подготовит отчёт к 5 вечера',
  '[00:09] Нет, не к 5, а к 6 вечера.',
].join('\n')

test('An anonymous recording retains both corrections without attributing them to a speaker', () => {
  const input = { materials: [recording] }
  const sources = parseSources(input)
  const items = analyze(input)
  assert.deepEqual(items.map(item => [item.kind, item.text, item.review?.type]), [
    ['question', 'Нужно ли отправлять договор клиенту?', 'cancel'],
    ['question', 'Игорь, к какому часу сможешь подготовить отчёт?', 'time'],
  ])
  const [delivery, report] = items
  assert.deepEqual(delivery.sources, sources.slice(0, 2))
  assert.deepEqual(report.sources, sources.slice(2))
  assert.deepEqual(delivery.review?.options, [
    { label: 'Подтвердить отмену', kind: 'decision', text: 'Пока не отправлять договор клиенту.' },
    { label: 'Оставить задачу', kind: 'task', text: 'Анна отправит договор клиенту.' },
  ])
  assert.deepEqual(report.review?.options.map(o => [o.label, o.text]), [
    ['18:00', 'Игорь подготовит отчёт к 18:00.'],
    ['17:00', 'Игорь подготовит отчёт к 17:00.'],
  ])
  for (const text of copies(items)) assert.doesNotMatch(text, /Анна отправит|17:00|18:00|Игорь подготовит|Что уточнить/u)
})

test('A direct retraction and an explicit negative decision supersede a promise in both exports', () => {
  const original = 'Саша: Я отправлю договор клиенту.'
  for (const stop of ['Саша: Стоп, договор пока не отправляем.', 'Саша: Отменяем отправку договора.',
    'Лена: Решили не отправлять договор клиенту.', 'Саша: Не отправлю договор клиенту, пока не проверим.']) {
    const input = { materials: [[original, stop].join('\n')] }
    const items = analyze(input)
    assert.equal(items.length, 1)
    assert.equal(items[0].review?.type, 'cancel')
    assert.deepEqual(items[0].sources, parseSources(input))
    for (const copy of copies(items)) assert.doesNotMatch(copy, /Саша отправит|Что уточнить/u)
  }
})

test('The speaker can correct a single deadline without losing the day or the old citation', () => {
  for (const [name, old, correction] of [
    ['Маша', '17:00', 'Не к 17:00, а к 18:00.'],
    ['Саша', '16:00', 'Нет, к 18:00.'],
    ['Лидия', '17:00', 'Нет, не к пяти, а к шести вечера.'],
  ]) {
    const input = { materials: [name + ': Я подготовлю отчёт завтра к ' + old + '.\n' + name + ': ' + correction],
      date: '2026-03-12' }
    const items = analyze(input)
    assert.equal(items.length, 1)
    assert.equal(items[0].kind, 'task')
    assert.equal(items[0].text, name + ' подготовит отчёт к 18:00 13 марта.')
    assert.deepEqual(items[0].sources, parseSources(input))
    assert.equal(items[0].review?.type, 'time')
    assert.deepEqual(items[0].review?.options.map(o => o.label), ['18:00', old])
    for (const copy of copies(items)) assert.ok(copy.includes('18:00') && !copy.includes(old))
  }
})

test('An unnamed objection, a different speaker or two possible referents cannot set a new deadline', () => {
  const first = 'Вера: Я подготовлю отчёт к 17:00.'
  for (const other of ['Не к 17:00, а к 18:00.', 'Иван: Нет, к 18:00.',
    'Вера: Отправлю письмо к 17:00.\nВера: Не к 17:00, а к 18:00.']) {
    const items = analyze({ materials: [first + '\n' + other] })
    assert.equal(items.length, other.includes('письмо') ? 2 : 1)
    assert.ok(items.every(item => item.kind === 'question' && item.review?.type === 'time'))
    for (const copy of copies(items)) assert.doesNotMatch(copy, /17:00|18:00/u)
  }
})

test('Preparing, drawing and sending to a different recipient stay separate from the cancelled action', () => {
  for (const [work, other, expected] of [
    ['Я нарисую макет.', 'Макет пока не печатаем.', 'Алия нарисует макет.'],
    ['Я подготовлю договор.', 'Отменяем отправку договора.', 'Алия подготовит договор.'],
    ['Я отправлю договор клиенту.', 'Договор пока не отправляем в бухгалтерию.', 'Алия отправит договор клиенту.'],
  ]) {
    const items = analyze({ materials: ['Алия: ' + work + '\nАлия: ' + other] })
    assert.deepEqual(items.map(item => [item.kind, item.text]), [['task', expected], ['decision', other]])
    assert.ok(items.every(item => !item.review))
  }
  const collective = analyze({ materials: ['Рисуем макет, но пока не печатаем.'] })
  assert.deepEqual(collective.map(item => item.text), ['Рисуем макет.', 'Пока не печатаем.'])
})

test('Cross-source agreement cannot reintroduce a withdrawn task or the old deadline', () => {
  const notes = 'Олег отправит договор клиенту к 16:00. https://example.org/contract'
  const promise = 'Олег: Я отправлю договор клиенту к 16:00.'
  for (const change of ['Олег: Стоп, договор пока не отправляем.', 'Олег: Нет, к 18:00.']) {
    const transcript = promise + '\n' + change
    for (const materials of [[notes, transcript], [transcript, notes]]) {
      const items = analyze({ materials })
      assert.equal(items.length, 1)
      assert.equal(items[0].sources.length, 3)
      assert.equal(items[0].review?.type, change.includes('Стоп') ? 'cancel' : 'time')
      assert.equal(items[0].conflict, undefined)
      for (const text of copies(items)) {
        assert.match(text, /https:\/\/example.org\/contract/u)
        assert.doesNotMatch(text, /16:00/u)
        if (change.includes('Стоп')) assert.doesNotMatch(text, /Олег отправит/u)
        else assert.match(text, /Олег отправит договор клиенту к 18:00/u)
      }
    }
  }
})

test('A normal discrepancy keeps conflict, a declined invitation alone receives owner review', () => {
  const notes = fixture.notes.map(n => n.text).join('\n')
  const transcript = fixture.transcript.map(r => [r.at, r.speaker + ':', r.text].join(' ')).join('\n')
  for (const materials of [[notes, transcript], [transcript, notes]]) {
    const rows = analyze({ materials, date: fixture.date })
    const letter = rows.find(item => item.kind === 'task')
    assert.ok(letter?.conflict && !letter.review)
    const review = rows.filter(row => row.review)
    assert.equal(review.length, 1)
    assert.equal(review[0].review?.type, 'owner')
    assert.ok(review[0].review?.options.every(o => o.kind === 'question' && !o.text.includes('Илья')))
  }
  assert.equal(analyze({ materials: ['Кто проверит форму?'] })[0].review, undefined)
})

test('Conflicting owners and an uncertain name receive a check, an ordinary open question does not', () => {
  const materials = ['Саша проверит макет.', 'Илья проверит макет.']
  for (const pair of [materials, materials.toReversed()]) {
    const items = analyze({ materials: pair })
    assert.equal(items.length, 1)
    assert.equal(items[0].kind, 'question')
    assert.equal(items[0].review?.type, 'owner')
    assert.deepEqual(items[0].review?.options.map(option => option.text), pair)
    for (const copy of copies(items)) assert.doesNotMatch(copy, /Саша|Илья/u)
  }
  const [candidate, open] = analyze({ materials: ['Форма регистрации — Илья?\nКогда откроем доступ?'] })
  assert.equal(candidate.review?.type, 'owner')
  assert.equal(candidate.kind, 'question')
  assert.doesNotMatch(candidate.text, /Илья/u)
  assert.equal(open.review, undefined)
})

test('A previous hold cannot cancel a later explicit promise or carry its old deadline into it', () => {
  const hold = 'Лена: Договор пока не отправляем.'
  const renewed = 'Саша: Я отправлю договор клиенту к 18:00.'
  for (const lines of [[hold, renewed], ['Саша: Я отправлю договор клиенту к 16:00.', hold, renewed]]) {
    const items = analyze({ materials: [lines.join('\n')] })
    assert.deepEqual(items.map(item => item.text), ['Саша отправит договор клиенту к 18:00.'])
    assert.equal(items[0].kind, 'task')
    assert.equal(items[0].sources.length, lines.length)
    for (const copy of copies(items)) assert.doesNotMatch(copy, /16:00|не отправляем/u)
  }
})

test('A warning can contain an address and an explanation in the same source', () => {
  const items = analyze({ materials: ['Саша: Я отправлю договор клиенту.\nЛена: Саша, подожди. Не отправляй, там чужие данные.'] })
  assert.equal(items[0].review?.type, 'cancel')
  for (const copy of copies(items)) assert.doesNotMatch(copy, /Саша отправит|Что уточнить/u)
})

test('Два переноса подряд сверяются с последним часом и сохраняют всю цепочку цитат', () => {
  for (const second of ['Не к 18:00, а к 19:00.', 'Переносим срок на 19:00.']) {
    const input = { materials: ['Маша: Я подготовлю отчёт к 17:00.\nМаша: Не к 17:00, а к 18:00.\nМаша: ' + second] }
    const items = analyze(input)
    assert.equal(items.length, 1)
    assert.deepEqual(items[0].sources, parseSources(input))
    assert.deepEqual(items[0].review?.options.map(o => o.label), ['19:00', '18:00', '17:00'])
    for (const text of copies(items)) {
      assert.match(text, /Маша подготовит отчёт к 19:00/)
      assert.doesNotMatch(text, /17:00|18:00/)
    }
  }
})

test('Устные отмены с «не надо» и «не будем» убирают старое поручение', () => {
  for (const stop of ['Не надо отправлять договор.', 'Договор отправлять не нужно.', 'Пока не будем отправлять договор.']) {
    const items = analyze({ materials: ['Саша: Завтра отправлю договор.\nСаша: ' + stop] })
    assert.equal(items.length, 1)
    assert.equal(items[0].review?.type, 'cancel')
    for (const text of copies(items)) assert.doesNotMatch(text, /Саша отправит/)
  }
})
