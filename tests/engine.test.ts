import { test } from 'node:test'
import assert from 'node:assert/strict'
import { analyze, parseSources, type ReviewItem } from '../src/engine/index.ts'
import meeting from './fixtures/meeting.json' with { type: 'json' }

const notes = meeting.notes.map(entry => entry.text).join('\n')
const transcript = meeting.transcript.map(entry => entry.at + ' ' + entry.speaker + ': ' + entry.text).join('\n')
const date = meeting.date

function task(items: ReviewItem[]) {
  const tasks = items.filter(item => item.kind === 'task')
  assert.equal(tasks.length, 1)
  return tasks[0]
}

function message(items: ReviewItem[]) {
  return items.flatMap(item => [item.text, item.conflict?.question, ...item.links]).filter(Boolean).join('\n')
}

test('Notes alone do not turn an invitation into a promise to send a letter', () => {
  const input = { materials: [notes], date }
  const items = analyze(input)
  assert.equal(task(items).text, 'Саша — приглашение к 16:00 12 марта.')
  assert.deepEqual(task(items).sources, [{ material: 0, line: 2, text: meeting.notes[1].text }])
  const question = items.find(row => row.kind === 'question')!
  assert.match(question.text, /что нужно сделать.*форм.*кто/iu)
  assert.deepEqual(question.links, ['https://example.org/form'])
  assert.doesNotMatch(message(items), /Илья|письмо|проверит|17:00/iu)
  assert.deepEqual(input, { materials: [notes], date })
})

test('Transcript alone distinguishes a proposal from agreement, preparation from sending', () => {
  const items = analyze({ materials: [transcript], date })
  const decision = items.filter(item => item.kind === 'decision')
  assert.equal(decision.length, 1)
  assert.match(decision[0].text, /13 марта.*только.*списк.*ожидания.*для всех.*позже/iu)
  assert.deepEqual(decision[0].sources.map(s => s.at), ['00:32', '01:14', '02:10'])
  assert.equal(task(items).text, 'Саша подготовит письмо с приглашением к 17:00 12 марта.')
  assert.deepEqual(task(items).sources[0], {
    material: 0, line: 4, speaker: 'Саша', at: '02:47', text: meeting.transcript[3].text,
  })
  assert.doesNotMatch(message(items), /отправит|Илья|https:|16:00|сразу для всех/iu)
})

test('Either source order gives one task, two times and a question until the user chooses', () => {
  for (const materials of [[notes, transcript], [transcript, notes]]) {
    const items = analyze({ materials, date })
    assert.equal(items.length, 3)
    const letter = task(items)
    assert.equal(letter.text, 'Саша подготовит письмо с приглашением 12 марта.')
    assert.deepEqual(letter.sources.map(s => s.material), [0, 1])
    assert.deepEqual(letter.conflict?.options.map(x => x.label).sort(), ['16:00', '17:00'])
    assert.equal(letter.conflict?.question, 'Саша, к какому часу сможешь подготовить письмо с приглашением?')
    assert.doesNotMatch(message(items), /16:00|17:00|Илья|отправит/iu)
  }
})

test('Unconfirmed owner remains a question supported by both quotes and the source link', () => {
  const items = analyze({ materials: [notes, transcript], date })
  const question = items.find(item => item.kind === 'question')!
  assert.equal(question.text, 'Кто проверит форму регистрации и к какому сроку?')
  assert.deepEqual(question.sources.map(s => [s.material, s.line]), [[0, 3], [1, 5], [1, 6]])
  assert.equal(question.sources.at(-1)?.speaker, 'Илья')
  assert.equal(message(items).match(/https:\/\/example.org\/form/gu)?.length, 1)
})

test('Without a date, relative days stay relative, including when another source uses a calendar day', () => {
  for (const materials of [[transcript], [notes, transcript], [transcript, notes]]) {
    const items = analyze({ materials })
    assert.match(task(items).text, /сегодня/iu)
    assert.match(items.find(item => item.kind === 'decision')!.text, /завтра/iu)
    assert.doesNotMatch(message(items), /Какой вариант согласован/iu)
  }
})

test('A selected option replaces the entire text, with the original versions still available', () => {
  const item = task(analyze({ materials: [notes, transcript], date }))
  assert.ok(item.conflict)
  const selected = item.conflict.options.find(option => option.label === '17:00')
  assert.equal(selected?.text, 'Саша подготовит письмо с приглашением к 17:00 12 марта.')
  assert.deepEqual(item.conflict.split.map(part => part.sources.length), [1, 1])
  assert.equal(item.sources.length, 2)
  assert.equal(new Set([item.id, ...item.conflict.split.map(part => part.id)]).size, 3)
  assert.ok(item.conflict.split.every(part => !part.conflict))
})

test('Unrelated people and actions in a single line or in meeting notes', () => {
  const parts = ['Решили перенести релиз на пятницу.', 'Лиза пришлёт макеты завтра к 15:00.', 'Артём, сможешь проверить вёрстку?']
  for (const separator of [' ', '\n', '\r\n']) {
    const items = analyze({ materials: [parts.join(separator)], date: '2028-02-28' })
    assert.deepEqual(items.map(item => item.kind), ['decision', 'task', 'question'])
    assert.equal(task(items).text, 'Лиза пришлёт макеты к 15:00 29 февраля.')
    assert.equal(items.at(-1)?.text, parts[2])
    assert.equal(new Set(items.map(item => item.id)).size, 3)
  }
})

test('Timestamps are not deadlines and empty lines do not renumber quotes', () => {
  const text = '\n[00:04:33] Софья: Я сегодня отправлю макет к 11:30.\r\n\nМихаил [00:05]: Проверю страницу завтра.'
  const input = { materials: [text], date: '2026-12-31' }
  assert.deepEqual(parseSources(input).map(s => [s.line, s.at, s.speaker]), [[2, '00:04:33', 'Софья'], [4, '00:05', 'Михаил']])
  assert.deepEqual(analyze(input).map(x => x.text), ['Софья отправит макет к 11:30 31 декабря.', 'Михаил проверит страницу 1 января.'])
})

test('Matching requires the same action and object, not just the same owner', () => {
  for (const other of ['Ирина отправит договор к 17:00.', 'Ирина подготовит презентацию к 17:00.']) {
    const items = analyze({ materials: ['Ирина подготовит договор к 16:00.', other] })
    assert.equal(items.length, 2)
    assert.ok(items.every(item => item.kind === 'task' && !item.conflict))
  }
})

test('New names, different deadlines, and equivalent repeated assignments', () => {
  const first = 'Вера — отчёт к 14:30 завтра.'
  const second = '08:42 Вера: Я подготовлю отчёт завтра к трём дня.'
  const item = task(analyze({ materials: [first, second], date }))
  assert.deepEqual(item.conflict?.options.map(x => x.label), ['14:30', '15:00'])
  assert.equal(item.text, 'Вера подготовит отчёт 13 марта.')
  const agreed = task(analyze({ materials: [first.replace('14:30', '15:00'), second], date }))
  assert.equal(agreed.conflict, undefined)
  assert.equal(agreed.sources.length, 2)
  const otherDay = task(analyze({ materials: ['Лена: Проверю накладную завтра.', 'Лена: Проверю накладную послезавтра.'], date }))
  assert.deepEqual(otherDay.conflict?.options.map(x => x.label), ['13 марта', '14 марта'])
  assert.equal(otherDay.text, 'Лена проверит накладную.')
})

test('A suggestion, question, refusal or unrelated speaker never assigns work', () => {
  for (const sentence of [
    'Павел: Я не смогу проверить файл завтра.',
    'Павел: Я не согласен, что запускаем завтра.',
    'Павел: Предлагаю завтра отправить анкету.',
    'Дарья: Может, Павел обновит презентацию?',
    'Павел: Я бы сделал отчёт до 15:00.',
    'Данил: Я проверю сборку к 15:00, но не обещаю.',
    'Дарья: У нас только заявка от Вадима на 16:00.',
    'Предложили перенести запуск.',
    'Просто случайный текст, не про работу.',
  ]) {
    assert.ok(analyze({ materials: [sentence] }).every(item => item.kind === 'question'), sentence)
  }
})

test('Errors are recoverable and do not mutate the source text', () => {
  const input = { materials: [notes], date: '2026-02-30' }
  assert.throws(() => analyze(input), /дату/u)
  assert.equal(input.materials[0], notes)
  assert.throws(() => analyze({ materials: ['   '] }), /Вставьте/u)
  assert.throws(() => analyze({ materials: ['а', 'б', 'в'] }), /двух/u)
  assert.throws(() => analyze({ materials: ['я'.repeat(100_001)] }), /100 000/u)
  assert.ok(analyze({ ...input, date }).length)
})

test('Coordinated actions keep separate deadlines and retain the same source', () => {
  const materials = ['Саша: Я подготовлю письмо к 16:00 и отправлю его к 17:00.']
  const result = analyze({ materials })
  assert.deepEqual(result.map(item => item.text), ['Саша подготовит письмо к 16:00.', 'Саша отправит письмо к 17:00.'])
  assert.notEqual(result[0].id, result[1].id)
  assert.deepEqual(result[0].sources, result[1].sources)
  const days = analyze({ materials: ['Оля: Я отправлю отчёт сегодня и проверю форму завтра.'], date })
  assert.deepEqual(days.map(item => item.text), ['Оля отправит отчёт 12 марта.', 'Оля проверит форму 13 марта.'])
})

test('Negative decisions and direct withdrawals remain negative', () => {
  const [decision] = analyze({ materials: ['Лена: Не запускаем бету для всех.'] })
  assert.equal(decision.kind, 'decision')
  assert.equal(decision.text, 'Не запускаем бету для всех.')
  const [question] = analyze({ materials: ['Аня подготовит отчёт к 16:00.\nАня: Я не успею подготовить отчёт.'] })
  assert.equal(question.kind, 'question')
  assert.equal(question.sources.length, 2)
  assert.doesNotMatch(question.text, /Аня|16:00/u)
})

test('Chatter stays outside the message and does not create hundreds of entries', () => {
  assert.deepEqual(analyze({ materials: ['Привет!\nСпасибо!\nКак слышно?\nДа.'] }), [])
  assert.deepEqual(analyze({ materials: ['За окном светило яркое солнце.'] }), [])
  const notes = 'Олег: У нас дождь.\n'.repeat(2_000) + 'Люба: Согласую список гостей завтра.'
  const output = analyze({ materials: [notes] })
  assert.deepEqual(output.filter(row => !row.excludedByDefault).map(row => row.text), ['Люба согласует список гостей завтра.'])
  assert.equal(output.length, 2)
  assert.equal(output[1].sources.length, 2_000)
})

test('A direct refusal in another source overrides a supposed appointment regardless of order', () => {
  const duty = 'Илья проверит форму к 17:00.'
  const refusal = 'Илья: Я не смогу проверить форму к 17:00.'
  for (const materials of [[duty, refusal], [refusal, duty]]) {
    const items = analyze({ materials })
    assert.deepEqual(items.map(item => item.kind), ['question'])
    assert.equal(items[0].sources.length, 2)
    assert.equal(items[0].text, 'Кто проверит форму и к какому сроку?')
  }
})

test('An identical date does not settle contradictory decisions about the audience', () => {
  const materials = ['Решили в пятницу запускать тестовую версию только по списку ожидания.',
    'Решили в пятницу запускать тестовую версию сразу для всех.']
  const result = analyze({ materials })
  assert.equal(result.length, 1)
  assert.equal(result[0].kind, 'question')
  assert.equal(result[0].sources.length, 2)
})

test('Different owners in two sources are not converted to two assignments', () => {
  const materials = ['Тимур подготовит презентацию.', 'Лев подготовит презентацию.']
  const result = analyze({ materials })
  assert.equal(result.length, 1)
  assert.equal(result[0].kind, 'question')
  assert.match(result[0].text, /Кто подготовит презентацию/u)
  assert.equal(result[0].sources.length, 2)
})

test('A second clause or a range cannot transfer a deadline to another action', () => {
  const actions = analyze({ materials: ['Саша: Я подготовлю письмо к 16:00, а отправлю его к 17:00.'] })
  assert.deepEqual(actions.map(item => item.text), ['Саша подготовит письмо к 16:00.', 'Саша отправит письмо к 17:00.'])
  const [unresolved] = analyze({ materials: ['Аня: Я проведу встречу с 16:00 до 17:00.'] })
  assert.equal(unresolved.kind, 'question')
  assert.match(unresolved.text, /с 16:00 до 17:00/u)
})

test('A refusal after a suggestion remains evidence against assignment in a separate note', () => {
  const assignment = 'Илья проверит форму к 17:00.'
  const example = meeting.transcript.slice(-2).map(line => line.speaker + ': ' + line.text).join('\n')
  for (const discussion of [example, 'Лена: Может, Илья проверит форму?\nИлья: Пока не обещаю, посмотрю по загрузке.']) {
    for (const materials of [[assignment, discussion], [discussion, assignment]]) {
      const items = analyze({ materials })
      assert.deepEqual(items.map(item => item.kind), ['question'])
      assert.equal(items[0].sources.length, 3)
      assert.doesNotMatch(items[0].text, /Илья|17:00/u)
    }
  }
})

test('Conversational introductions and informal verbs keep the speaker and the correct action', () => {
  const materials = [
    '[10:20] Дима: Скину презентацию завтра.\n[10:21] Лера: Отлично, я соберу фидбек до среды.\n[10:22] Борис: Предлагаю отменить рассылку.\nКирилл: Хорошо, я проверю сборку к 15:00.\nМаша: Я займусь документацией.\nМарат: Тогда я зафиксирую решения.',
  ]
  assert.deepEqual(analyze({ materials, date }).map(item => item.text), [
    'Дима скинет презентацию 13 марта.', 'Лера соберёт фидбек до среды.', 'Отменить рассылку?',
    'Кирилл проверит сборку к 15:00.', 'Маша займётся документацией.', 'Марат зафиксирует решения.',
  ])
  const noSpeaker = analyze({ materials: ['Тогда я зафиксирую решения.'] })
  assert.equal(noSpeaker[0].kind, 'question')
  assert.match(noSpeaker[0].text, /Кто зафиксирует решения/u)
})

test('Introductory decision, ownership and open question can share one line', () => {
  const result = analyze({ materials: ['На созвоне договорились, что в понедельник тестируем регистрацию. Амина берёт на себя прототип. Кто будет на встрече?'] })
  assert.deepEqual(result.map(item => [item.kind, item.text]), [
    ['decision', 'В понедельник тестируем регистрацию.'],
    ['task', 'Амина берёт на себя прототип.'],
    ['question', 'Кто будет на встрече?'],
  ])
})

test('Rejecting a proposed deadline by name and time does not silently assign either time', () => {
  const original = 'Иван проверит форму к 11:00.'
  const reply = 'Иван: В 11:00 не успею, давайте к 12:00.'
  for (const materials of [[original, reply], [reply, original]]) {
    const items = analyze({ materials })
    assert.deepEqual(items.map(item => item.kind), ['question'])
    assert.equal(items[0].sources.length, 2)
    assert.doesNotMatch(items[0].text, /11:00|12:00/u)
  }
})

test('A direct invitation and a refusal stay with the open task, without repeating either in chat', () => {
  const request = 'Надо проверить схему рассадки.'
  const reply = 'Пока не обещаю, я на выезде.'
  for (const prompt of ['Роман, сможешь?', 'Сможешь?']) {
    const notes = 'Схема рассадки — Роман? https://example.org/seats'
    const transcript = '02:01 Марина: ' + request + ' ' + prompt + '\n02:15 Роман: ' + reply
    for (const materials of [[transcript], [notes, transcript], [transcript, notes]]) {
      const items = analyze({ materials })
      assert.deepEqual(items.map(item => item.kind), ['question'])
      assert.equal(items[0].text, 'Кто проверит схему рассадки и к какому сроку?')
      assert.deepEqual(items[0].links, materials.length === 2 ? ['https://example.org/seats'] : [])
      assert.deepEqual(items[0].sources.filter(s => s.at).map(s => [s.at, s.text]), [
        ['02:01', request + ' ' + prompt], ['02:15', reply],
      ])
    }
  }
  const differentRequest = analyze({ materials: ['Надо проверить схему рассадки. Роман, сможешь привезти проектор?'] })
  assert.equal(differentRequest.length, 2)
})
