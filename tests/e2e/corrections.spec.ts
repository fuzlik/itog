import { expect, test, type Page } from '@playwright/test'
import type { HistorySummary } from '../../src/mac.ts'
import sample from '../fixtures/meeting.json' with { type: 'json' }
import { button, material, message, openMaterials, showPanel } from './navigation.ts'

const transcript = [
  '[00:00] Анна отправит договор клиенту',
  '[00:03] Стоп. договор пока не отправляем',
  '[00:06] Игорь подготовит отчёт к 5 вечера',
  '[00:09] Нет, не к 5, а к 6 вечера.',
].join('\n')
const title = 'Сверка с клиентом'
const cancelQuestion = 'Нужно ли отправлять договор клиенту?'
const timeQuestion = 'Игорь, к какому часу сможешь подготовить отчёт?'
const cancelled = 'Пока не отправлять договор клиенту.'
const rescheduled = 'Игорь подготовит отчёт к 18:00.'
const checks = (page: Page) => page.getByRole('region', { name: /^Нужно проверить / })
const row = (page: Page, text: string) => page.getByRole('article').filter({ has: page.getByText(text, { exact: true }) })
const invitation = (page: Page) => page.getByRole('article').filter({ has: button(page, '17:00') })

type Command = { action: 'info' | 'state' | 'discardAudio' | 'historyList' }
  | { action: 'historyLoad'; id: string }
  | ({ action: 'historySave'; payload: string } & Omit<HistorySummary, 'createdAt' | 'updatedAt'>)
  | { action: 'copy'; text: string }
  | { action: 'save'; name: string; text: string }

// Keep only the native boundary in memory. Parsing, editing, serialization
// and restoring a meeting all use the real app. Never touch the Mac clipboard.
async function start(page: Page) {
  const records = new Map<string, { summary: HistorySummary; payload: string }>()
  const copies: string[] = []
  const files: { name: string; text: string }[] = []
  await page.exposeFunction('itogPostMessage', (request: Command) => {
    switch (request.action) {
      case 'info': return { audio: false, ai: false, theme: null }
      case 'state':
      case 'discardAudio': return true
      case 'historyList': return Array.from(records.values(), item => item.summary)
      case 'historySave': {
        const { id, title, date, preview, payload } = request
        const updatedAt = Date.now()
        const summary = { id, title, date, preview, updatedAt, createdAt: records.get(id)?.summary.createdAt ?? updatedAt }
        records.set(id, { summary, payload })
        return summary
      }
      case 'historyLoad': return records.get(request.id)!.payload
      case 'copy': copies.push(request.text); return true
      case 'save': files.push({ name: request.name, text: request.text }); return true
      default: throw new Error('Unexpected native call')
    }
  })
  await page.addInitScript(() => {
    const postMessage = (request: unknown) => Reflect.get(window, 'itogPostMessage')(request)
    Object.defineProperty(window, 'webkit', { value: { messageHandlers: { itog: { postMessage } } } })
  })
  await page.goto('/')

  async function reopen(name: string) {
    await expect(page.getByText('Сохранено на Mac', { exact: true })).toBeVisible()
    expect(records.size).toBe(1)
    await page.reload()
    await button(page, `Открыть встречу „${name}“`).click()
    await expect(page.getByRole('heading', { name, level: 1, exact: true })).toBeVisible()
  }

  async function exportBoth() {
    await showPanel(page, 'Для чата')
    const preview = await message(page).innerText()
    const index = copies.length
    await button(page, 'Скопировать').click()
    await expect.poll(() => copies[index]).toBe(preview)
    await button(page, 'Сохранить протокол').click()
    await expect.poll(() => files[index]?.name).toMatch(/\.txt$/)
    return { chat: copies[index], file: files[index] }
  }
  return { reopen, exportBoth }
}

async function create(page: Page, text = transcript) {
  await openMaterials(page)
  await page.getByLabel('Название встречи').fill(title)
  await material(page, 1).fill(text)
  await button(page, 'Собрать итог').click()
  await expect(page.getByRole('heading', { name: title, level: 1 })).toBeVisible()
}

async function reveal(page: Page, text: string, lines: string[]) {
  await checks(page).getByRole('button').filter({ hasText: text }).click()
  await expect(button(page, 'Протокол')).toHaveAttribute('aria-pressed', 'true')
  const item = row(page, text)
  await expect(item).toBeFocused()
  const quotes = item.getByRole('blockquote')
  await expect(quotes).toHaveCount(lines.length)
  for (const [index, line] of lines.entries()) {
    await expect(quotes.nth(index)).toBeVisible()
    await expect(quotes.nth(index)).toContainText(line)
  }
  return item
}

test('Отмена и перенос без автора — до выбора в чат и TXT попадают только вопросы', async ({ page }) => {
  const { exportBoth, reopen } = await start(page)
  await create(page)
  await expect(checks(page)).toHaveAccessibleName('Нужно проверить 2 пункта')
  const pending = await exportBoth()
  const questions = `• ${cancelQuestion}\n• ${timeQuestion}`
  expect(pending.chat).toBe(`${title}\n\nНужно уточнить\n${questions}`)
  expect(pending.file).toEqual({ name: `Протокол — ${title}.txt`, text: `${title}\n\nОткрытые вопросы\n${questions}` })

  const contract = await reveal(page, cancelQuestion, ['Анна отправит договор клиенту', 'Стоп. договор пока не отправляем'])
  await expect(contract.getByRole('blockquote')).toContainText(['00:00', '00:03'])
  await button(page, 'Подтвердить отмену').click()
  await expect(checks(page)).toHaveAccessibleName('Нужно проверить 1 пункт')
  const task = await reveal(page, timeQuestion, ['Игорь подготовит отчёт к 5 вечера', 'Нет, не к 5, а к 6 вечера.'])
  await expect(task.getByRole('blockquote')).toContainText(['00:06', '00:09'])
  await button(page, '18:00').click()
  await expect(checks(page)).toHaveCount(0)
  await reopen(title)
  await expect(checks(page)).toHaveCount(0)
  const verified = await exportBoth()
  expect(verified.chat).toBe(`${title}\n\n${cancelled}\n\n${rescheduled}`)
  expect(verified.file.text).toBe(`${title}\n\nРешения\n• ${cancelled}\n\nЗадачи\n• ${rescheduled}`)

  await showPanel(page, 'Протокол')
  for (const text of [cancelled, rescheduled]) {
    await row(page, text).getByRole('button', { name: 'Отменить правку' }).click()
  }
  await expect(checks(page)).toHaveAccessibleName('Нужно проверить 2 пункта')
  expect(await exportBoth()).toEqual(pending)
})

test('Узкий экран — можно проверить цитаты из чата и оставить вопрос без назначения', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 780 })
  const { exportBoth } = await start(page)
  await create(page)
  await showPanel(page, 'Для чата')
  await expect(checks(page)).toBeVisible()
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  await reveal(page, cancelQuestion, ['Анна отправит', 'пока не отправляем'])
  await button(page, 'Оставить вопрос об отмене').click()
  await expect(checks(page)).not.toContainText(cancelQuestion)
  await reveal(page, timeQuestion, ['отчёт к 5', 'а к 6 вечера'])
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  await button(page, 'Оставить вопрос о сроке').click()
  await expect(checks(page)).toHaveCount(0)
  const { chat, file } = await exportBoth()
  for (const text of [chat, file.text]) {
    expect(text).toContain(cancelQuestion)
    expect(text).toContain(timeQuestion)
    expect(text).not.toMatch(/Анна|17:00|18:00|Задачи/)
  }
})

test('Уточнение от того же участника меняет время, подтверждение и отмена переживают перезагрузку', async ({ page }) => {
  const { exportBoth, reopen } = await start(page)
  await create(page, '00:42 Маша: Я подготовлю отчёт к 17:00.\n00:48 Маша: Не к 17:00, а к 18:00.')
  const updated = 'Маша подготовит отчёт к 18:00.'
  const initial = await exportBoth()
  for (const text of [initial.chat, initial.file.text]) {
    expect(text).toContain(updated)
    expect(text).not.toContain('17:00')
  }
  const task = await reveal(page, updated, ['Я подготовлю отчёт к 17:00.', 'Не к 17:00, а к 18:00.'])
  await task.getByRole('button', { name: '18:00', exact: true }).click()
  await expect(checks(page)).toHaveCount(0)
  await reopen(title)
  await expect(checks(page)).toHaveCount(0)
  await task.getByRole('button', { name: 'Отменить правку' }).click()
  await expect(checks(page)).toHaveAccessibleName('Нужно проверить 1 пункт')
  await reopen(title)
  await expect(checks(page)).toContainText(updated)
  expect(await exportBoth()).toEqual(initial)
})

test('Подтверждённый вопрос не назначает Илью и не скрывает конфликт сроков письма', async ({ page }) => {
  const { exportBoth, reopen } = await start(page)
  await button(page, 'Открыть пример').click()
  await expect(checks(page)).toHaveAccessibleName('Нужно проверить 2 пункта')
  const question = 'Кто проверит форму регистрации и к какому сроку?'
  const owner = await reveal(page, question, [sample.notes[2].text, sample.transcript[4].text, sample.transcript[5].text])
  await owner.getByRole('button', { name: 'Оставить вопрос об исполнителе' }).click()
  await expect(checks(page)).toHaveAccessibleName('Нужно проверить 1 пункт')
  await reopen(sample.title)
  await expect(checks(page)).toHaveAccessibleName('Нужно проверить 1 пункт')
  await expect(checks(page)).toContainText('Саша')
  const { chat, file } = await exportBoth()
  for (const text of [chat, file.text]) {
    expect(text).toContain(question + ' https://example.org/form')
    expect(text).not.toMatch(/Илья|16:00|17:00/)
  }
})

test('Смена категории на вопрос скрывает все варианты срока, отмена возвращает выбор', async ({ page }) => {
  const { exportBoth } = await start(page)
  await button(page, 'Открыть пример').click()
  await invitation(page).getByRole('button', { name: 'Изменить' }).click()
  const replacement = 'Нужно ли готовить письмо с приглашением?'
  await page.getByLabel('Категория').selectOption('question')
  await page.getByLabel('Текст пункта').fill(replacement)
  await button(page, 'Сохранить').click()
  await expect(row(page, replacement)).toBeVisible()
  await expect(row(page, replacement).getByRole('blockquote')).toHaveCount(2)
  await expect(button(page, /^(16:00|17:00|Оставить вопрос|Это разные задачи)$/)).toHaveCount(0)
  await expect(checks(page).getByRole('button', { name: /16:00|17:00/ })).toHaveCount(0)
  const { chat, file } = await exportBoth()
  for (const text of [chat, file.text]) {
    expect(text).toContain(replacement)
    expect(text).not.toMatch(/Саша|16:00|17:00|к какому часу/)
  }
  await showPanel(page, 'Протокол')
  await row(page, replacement).getByRole('button', { name: 'Отменить правку' }).click()
  await expect(button(page, '16:00')).toBeVisible()
  await expect(button(page, '17:00')).toBeVisible()
  await expect(checks(page)).toContainText('Саша')
})

test('Выбор часа не стирает правку, пробел и перезапуск сохраняют её, час и ручной пункт', async ({ page }) => {
  const { exportBoth, reopen } = await start(page)
  await button(page, 'Открыть пример').click()
  await invitation(page).getByRole('button', { name: 'Изменить' }).click()
  await page.getByLabel('Текст пункта').fill('Саша подготовит черновик письма для проверки 12 марта.')
  await button(page, 'Сохранить').click()
  await button(page, '16:00').click()
  await expect(invitation(page)).toContainText('Саша подготовит черновик письма для проверки к 16:00 12 марта.')
  await button(page, '17:00').click()
  const chosen = 'Саша подготовит черновик письма для проверки к 17:00 12 марта.'
  await expect(invitation(page)).toContainText(chosen)
  await button(page, 'Добавить пункт').click()
  const manual = 'Кто согласует финальный макет?'
  await page.getByLabel('Категория').selectOption('question')
  await page.getByLabel('Текст пункта').fill(manual)
  await button(page, 'Сохранить').click()
  const original = await exportBoth()
  for (const text of [original.chat, original.file.text]) {
    expect(text.split(chosen)).toHaveLength(2)
    expect(text.split(manual)).toHaveLength(2)
    expect(text).not.toMatch(/16:00|к какому часу/)
  }
  await button(page, 'К материалам').click()
  const notes = material(page, 1)
  await notes.fill(await notes.inputValue() + ' ')
  await button(page, 'Собрать итог').click()
  await button(page, 'Пересобрать').click()
  await expect(button(page, '17:00')).toHaveAttribute('aria-pressed', 'true')
  expect(await exportBoth()).toEqual(original)
  await reopen(sample.title)
  await expect(button(page, '17:00')).toHaveAttribute('aria-pressed', 'true')
  expect(await exportBoth()).toEqual(original)
  await showPanel(page, 'Протокол')
  await invitation(page).getByRole('button', { name: /Показать цитаты/ }).click()
  await expect(invitation(page).getByRole('blockquote')).toContainText([sample.notes[1].text, sample.transcript[3].text])
})
