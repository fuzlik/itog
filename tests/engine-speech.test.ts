import { test } from 'node:test'
import assert from 'node:assert/strict'
import { analyze, parseSources, type ReviewItem } from '../src/engine/index.ts'

// Verbatim transcripts of synthetic recordings. No model or audio files are
// required for these tests of the boundary between transcription and review.
const shortRecording = `[00:00] Кллеги, всем привет
[00:02] Решили запустить сайт в пятницу
[00:05] Анна подготовит отчёт завтра.
[00:08] Кто проверит макет`

const longerRecording = `[00:00] Добрый день, коллеги. Сегодня мы обсуждаем запуск беты. Давайте начнём
[00:06] Договорились. Завтра пускаем только тех, кто в списке ожидания, когда откроем для всех, решим позже.
[00:14] Саша подготовит письмо с приглашением сегодня к 5 вечера
[00:18] Ещё надо проверить форму регистрации. Может, Илья возьмёт?
[00:23] Пока не обещаю, посмотрю по загрузке.
[00:27] Я завтра пришлю договор
[00:29] Кто согласует бюджет? Спасибо всем`

const date = '2026-03-12'

function visible(rows: ReviewItem[]) {
  return rows.filter(row => !row.excludedByDefault).map(row => [row.kind, row.text])
}

test('Timecodes are evidence, not speakers or deadlines, even without punctuation', () => {
  const materials = [shortRecording]
  const items = analyze({ materials })
  assert.deepEqual(visible(items), [
    ['decision', 'Решили запустить сайт в пятницу.'],
    ['task', 'Анна подготовит отчёт завтра.'],
    ['question', 'Кто проверит макет?'],
  ])
  assert.deepEqual(items.map(item => item.sources[0].at), ['00:02', '00:05', '00:08'])
  assert.deepEqual(items.flatMap(item => item.sources), parseSources({ materials }).slice(1))
  assert.ok(items.every(item => item.sources[0].speaker === undefined))
  assert.equal(items[2].sources[0].text, 'Кто проверит макет')
})

test('Recording with greetings, a refusal, a spoken hour, and an anonymous first person', () => {
  const rows = analyze({ materials: [longerRecording], date })
  assert.deepEqual(visible(rows), [
    ['decision', '13 марта пускаем только тех, кто в списке ожидания. Когда откроем для всех, решим позже.'],
    ['task', 'Саша подготовит письмо с приглашением к 17:00 12 марта.'],
    ['question', 'Кто проверит форму регистрации и к какому сроку?'],
    ['question', 'Кто пришлёт договор 13 марта?'],
    ['question', 'Кто согласует бюджет?'],
  ])
  const question = rows.find(row => row.text.startsWith('Кто проверит'))!
  assert.deepEqual(question.sources.map(source => source.at), ['00:18', '00:23'])
  assert.ok(rows.every(row => row.sources.every(source => !source.speaker)))
  assert.equal(rows.find(row => row.kind === 'task')?.sources[0].text, 'Саша подготовит письмо с приглашением сегодня к 5 вечера')
})

test('Lowercase or run-on speech can contain distinct decisions, actions and questions in one quote', () => {
  for (const join of [' ', '. ', ', ']) {
    const phrase = ['решили запустить сайт в пятницу', 'анна подготовит отчет завтра', 'кто проверит макет'].join(join)
    const result = analyze({ materials: ['[01:12:34] ' + phrase], date })
    assert.deepEqual(visible(result), [
      ['decision', 'Решили запустить сайт в пятницу.'],
      ['task', 'Анна подготовит отчет 13 марта.'],
      ['question', 'Кто проверит макет?'],
    ])
    assert.equal(new Set(result.map(item => item.id)).size, 3)
    assert.ok(result.every(item => item.sources[0].text === phrase && item.sources[0].at === '01:12:34'))
  }
})

test('No assignments from an earlier name, a tentative idea, or an implied question', () => {
  const lines = [
    '[00:00] Решили ли мы перенести сборку на пятницу',
    '[00:03] Может, Данил отправит макет?',
    '[00:06] Пока не обещаю',
    '[00:08] Проверю доступы завтра',
    '[00:10] Я сегодня пришлю презентацию',
    '[00:12] Пока неизвестно, кто ответит за отчёт.',
  ]
  const rows = analyze({ materials: [lines.join('\n')] })
  assert.ok(rows.every(item => item.kind === 'question'))
  assert.ok(rows.some(item => item.text === 'Кто проверит доступы завтра?'))
  assert.ok(rows.some(item => item.text === 'Кто пришлёт презентацию сегодня?'))
  assert.ok(rows.some(item => item.text === 'Решили ли мы перенести сборку на пятницу?'))
})

test('Mic checks, short greetings and acoustic event labels are not meeting results', () => {
  const text = '[00:00] Коллеги, слышно меня?\n[00:03] [музыка]\n[00:06] Вот, да, так. Давайте начнём.\n[00:07] Спасибо всем.\n[00:10]'
  assert.deepEqual(analyze({ materials: [text] }), [])
})

test('Spoken times are converted only when the time of day is explicit', () => {
  const lines = [
    '[00:04] так, значит, завтра марина пришлет бюджет к пяти часам вечера',
    '[00:08] Александр отправит письмо в девять утра',
    '[00:12] Я сегодня подготовлю договор к трём часам дня',
    '[00:15] Валерия проверит документ к пяти',
    '[00:20] кто согласует список',
  ]
  assert.deepEqual(visible(analyze({ materials: [lines.join('\n')], date })), [
    ['task', 'Марина пришлёт бюджет к 17:00 13 марта.'],
    ['task', 'Александр отправит письмо в 09:00.'],
    ['question', 'Кто подготовит договор к 15:00 12 марта?'],
    ['task', 'Валерия проверит документ к пяти.'],
    ['question', 'Кто согласует список?'],
  ])
})

test('All 100,000 characters are considered, including the last timecode after chatter', () => {
  const intro = '[00:00] Решили перенести обсуждение на пятницу.\n'
  const talk = '[00:24] Сегодня коротко расскажу о прошлой неделе.\n'
  const end = '[01:40:00] Анастасия передаст макеты завтра. Кто посмотрит заявку'
  const gap = 100_000 - intro.length - end.length
  const input = intro + talk.repeat(Math.floor(gap / talk.length)).padEnd(gap) + end
  assert.equal(input.length, 100_000)
  const items = analyze({ materials: [input] })
  assert.deepEqual(visible(items), [
    ['decision', 'Решили перенести обсуждение на пятницу.'],
    ['task', 'Анастасия передаст макеты завтра.'],
    ['question', 'Кто посмотрит заявку?'],
  ])
  assert.equal(items[2].sources[0].at, '01:40:00')
  assert.equal(items.length, 4)
  assert.equal(items[3].excludedByDefault, true)
})

test('Repeated decisions merge across speech segments with or without final punctuation, retaining every citation', () => {
  const phrase = 'Договорились. Завтра пускаем только тех, кто в списке ожидания. Когда откроем для всех, решим позже'
  const turns = ['', '.', '!', '…'].map((suffix, index) => '[00:0' + index + '] ' + phrase + suffix)
  const rows = analyze({ materials: [turns.join('\n')], date })
  assert.deepEqual(visible(rows), [
    ['decision', '13 марта пускаем только тех, кто в списке ожидания. Когда откроем для всех, решим позже.'],
  ])
  assert.deepEqual(rows[0].sources.map(s => [s.at, s.text]), turns.map(turn => [turn.slice(1, 6), turn.slice(8)]))
})
