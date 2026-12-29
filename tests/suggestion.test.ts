import test from 'node:test'
import assert from 'node:assert/strict'
import { checkedSuggestion } from '../server/localAssistant.ts'

test('Сокращение не должно менять цифры, ссылки, отрицания и вопрос', () => {
  const question = 'Кто сможет проверить макет до 17:00?'
  assert.equal(checkedSuggestion(question,'Кто проверит макет до 17:00? [end of text]',true),'Кто проверит макет до 17:00?')
  for (const bad of ['Миша проверит до 17:00.', 'Кто проверит до 16:00?', 'Кто проверит макет?', 'Кто не проверит до 17:00?', question]) {
    assert.equal(checkedSuggestion(question, bad, true), undefined)
  }
  assert.equal(checkedSuggestion('Проверить форму https://example.org/form', 'Проверить форму', false), undefined)
})

test('Отбрасываем ответ с другим человеком или датой и убираем внешние кавычки', () => {
  const full = 'Саша в рамках договорённости проверит макет к 17:00 12 марта.'
  const brief = 'Саша проверит макет к 17:00 12 марта.'
  assert.equal(checkedSuggestion(full, '"' + brief + '" [end of text]', false), brief)
  assert.equal(checkedSuggestion(full, '«' + brief + '»', false), brief)
  assert.equal(checkedSuggestion(full, brief.replace('Саша', 'Вова'), false), undefined)
  assert.equal(checkedSuggestion(full, brief.replace('марта', 'мая'), false), undefined)
})
