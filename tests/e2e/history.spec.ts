import { expect, test, type Page } from '@playwright/test'
import type { HistorySummary } from '../../src/mac.ts'
import sample from '../fixtures/meeting.json' with { type: 'json' }
import { button, material, message, openMaterials, showPanel } from './navigation.ts'

type Save = Pick<HistorySummary, 'id' | 'title' | 'date' | 'preview'> & { action: 'historySave'; payload: string }
type Command = Save | { action: 'historyDelete' | 'historyLoad'; id: string }
  | { action: 'historyList' | 'info' } | { action: 'state'; autosaving: boolean; saveFailed: boolean }
type RecordData = { summary: HistorySummary; payload: string }

const notes = sample.notes.map(row => row.text).join('\n')
const transcript = sample.transcript.map(row => `${row.at} ${row.speaker}: ${row.text}`).join('\n')
const title = 'Открытие регистрации'
const edit = 'Кто проверит форму регистрации перед запуском?'
const historyPanel = (page: Page) => page.getByRole('complementary', { name: 'История встреч' })
const openRecord = (page: Page, name: string) => button(page, `Открыть встречу „${name}“`)
const removeRecord = (page: Page, name: string) => button(page, `Удалить встречу „${name}“`)
const heading = (page: Page, name: string) => page.getByRole('heading', { name, level: 1, exact: true })
const search = (page: Page) => page.getByRole('searchbox', { name: 'Поиск по встречам' })
const saved = (page: Page) => page.getByText('Сохранено на Mac', { exact: true })

// Each test gets a fresh store in the Playwright process. Reloading the page
// destroys all React state. Only the summaries and opaque JSON strings survive.
async function start(page: Page) {
  const records = new Map<string, RecordData>()
  const failures = new Set<Command['action']>()
  const saveIds: string[] = []
  const unexpected: string[] = []
  const state = { autosaving: false, saveFailed: false }
  let nextWrite: Promise<void> | undefined
  function delayWrite() {
    let release!: () => void
    nextWrite = new Promise(resolve => { release = resolve })
    return release
  }
  let clock = Date.now()
  await page.exposeFunction('itogPostMessage', async (request: Command) => {
    const { action } = request
    if (action === 'historySave') saveIds.push(request.id)
    if (failures.has(action)) throw new Error(action === 'historyLoad' ? 'invalid' : 'storage')
    switch (action) {
      case 'info': return { audio: false, ai: false, theme: null }
      case 'state':
        state.autosaving = request.autosaving
        state.saveFailed = request.saveFailed
        return true
      case 'historyList':
        return Array.from(records.values(), item => item.summary).sort((a, b) => b.updatedAt - a.updatedAt)
      case 'historySave': {
        const { id, title, date, preview, payload } = request
        if (!/^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i.test(id) ||
            [title, date, preview, payload].some(value => typeof value !== 'string')) throw new Error('invalid')
        JSON.parse(payload)
        const hold = nextWrite
        nextWrite = undefined
        if (hold) await hold
        const updatedAt = ++clock
        const summary = { id, title, date, preview, updatedAt, createdAt: records.get(id)?.summary.createdAt ?? updatedAt }
        records.set(id, { summary, payload })
        return summary
      }
      case 'historyLoad': {
        const item = records.get(request.id)
        if (!item) throw new Error('missing')
        return item.payload
      }
      case 'historyDelete': return records.delete(request.id)
      default:
        unexpected.push(action)
        throw new Error('Unexpected native call')
    }
  })
  await page.addInitScript(() => {
    const postMessage = (request: unknown) => Reflect.get(window, 'itogPostMessage')(request)
    Object.defineProperty(window, 'webkit', { value: { messageHandlers: { itog: { postMessage } } } })
  })
  await page.goto('/')
  await expect(button(page, 'История встреч')).toBeVisible()
  return { records, failures, saveIds, unexpected, state, delayWrite }
}

test('Быстрый разворот панели не оставляет скрытую историю поверх окна', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await start(page)
  await button(page, 'История встреч').click()
  await page.evaluate(() => {
    document.querySelector<HTMLElement>('#history-panel header button')!.click()
    document.querySelector<HTMLElement>('.show-history')!.click()
  })
  await expect(historyPanel(page)).toBeVisible()
  await search(page).fill('Пилот')
  await button(page, 'Скрыть панель').click()
  await expect(page.locator('#history-panel')).toHaveCount(0)
  await expect(button(page, 'История встреч')).toBeFocused()
})

async function createMeeting(page: Page, name = title) {
  await openMaterials(page)
  await page.getByLabel('Название встречи').fill(name)
  await page.getByLabel('Дата встречи').fill(sample.date)
  await material(page, 1).fill(notes)
  await button(page, 'Добавить источник').click()
  await material(page, 2).fill(transcript)
  await button(page, 'Собрать итог').click()
  await expect(heading(page, name)).toBeVisible()
}

async function menu(page: Page) {
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('itog-menu', { detail: 'history' })))
}

test('История Mac сохраняет выбор срока и правку без дублей, исходные цитаты остаются', async ({ page }) => {
  const { records, saveIds, unexpected } = await start(page)
  await createMeeting(page)
  await expect(saved(page)).toBeVisible()
  expect(records.size).toBe(1)
  const [{ summary }] = [...records.values()]
  expect(summary).toMatchObject({ title, date: sample.date })
  expect(summary.preview.trim()).not.toBe('')
  await button(page, '17:00').click()
  const row = page.getByRole('article').filter({ hasText: /форм[уаы] регистрации/i })
  await row.getByRole('button', { name: 'Изменить' }).click()
  await page.getByLabel('Текст пункта').fill(edit)
  await button(page, 'Сохранить').click()
  await expect.poll(() => records.get(summary.id)?.payload).toContain(edit)
  await expect(saved(page)).toBeVisible()
  await page.reload()
  await expect(historyPanel(page).getByRole('listitem')).toHaveCount(1)
  await openRecord(page, title).click()
  await expect(heading(page, title)).toBeVisible()
  await expect(button(page, '17:00')).toHaveAttribute('aria-pressed', 'true')
  await button(page, /Показать цитаты.*Саша/).click()
  await expect(page.getByRole('blockquote').filter({ hasText: sample.notes[1].text })).toBeVisible()
  await expect(page.getByRole('blockquote').filter({ hasText: sample.transcript[3].text })).toContainText('02:47')
  await expect(row).toContainText('Ваша правка')
  await showPanel(page, 'Для чата')
  await expect(message(page)).toContainText(edit)
  await expect(message(page)).toContainText('https://example.org/form')
  await expect(message(page)).toContainText('17:00')
  await expect(message(page)).not.toContainText(/16:00|Илья|к какому часу/)
  await button(page, 'К материалам').click()
  await expect(material(page, 1)).toHaveValue(notes)
  await expect(material(page, 2)).toHaveValue(transcript)
  await expect(page.getByLabel('Дата встречи')).toHaveValue(sample.date)
  await button(page, 'Вернуться к итогу').click()
  await expect(saved(page)).toBeVisible()
  expect(new Set(saveIds)).toEqual(new Set([summary.id]))
  expect(records.size).toBe(1)
  expect(unexpected).toEqual([])
})

test('Поиск и порядок встреч после перезагрузки, отмена удаления и удаление текущей встречи', async ({ page }) => {
  const { records } = await start(page)
  await createMeeting(page)
  await expect(saved(page)).toBeVisible()
  await page.reload()
  await button(page, 'Открыть пример').click()
  await expect(heading(page, sample.title)).toBeVisible()
  await expect.poll(() => records.size).toBe(2)
  await page.reload()
  const rows = historyPanel(page).getByRole('listitem')
  await expect(rows).toHaveCount(2)
  await expect(rows.first()).toContainText(sample.title)
  await search(page).fill('РЕГИСТР')
  await expect(rows).toHaveCount(2)
  await search(page).fill('ОТКРЫТИЕ РЕГ')
  await expect(rows).toHaveCount(1)
  await expect(openRecord(page, title)).toBeVisible()
  await search(page).fill('несуществующая встреча')
  await expect(page.getByText('Ничего не найдено')).toBeVisible()
  await search(page).press('Escape')
  await expect(rows).toHaveCount(2)
  await openRecord(page, title).click()
  await expect(heading(page, title)).toBeVisible()
  await openRecord(page, title).hover()
  await removeRecord(page, title).click()
  const dialog = page.getByRole('dialog').filter({ hasText: 'Удалить встречу из истории?' })
  await dialog.getByRole('button', { name: 'Отмена' }).click()
  await expect(heading(page, title)).toBeVisible()
  expect(records.size).toBe(2)
  await openRecord(page, title).hover()
  await removeRecord(page, title).click()
  await dialog.getByRole('button', { name: 'Удалить', exact: true }).click()
  await expect(button(page, 'Вставить текст')).toBeVisible()
  await expect.poll(() => records.size).toBe(1)
  await page.reload()
  await expect(rows).toHaveCount(1)
  await expect(openRecord(page, title)).toHaveCount(0)
  await openRecord(page, sample.title).click()
  await expect(heading(page, sample.title)).toBeVisible()
})

test('Сбой автосохранения оставляет протокол открытым, повтор сохраняет ту же встречу', async ({ page }) => {
  const { records, failures, saveIds, state } = await start(page)
  failures.add('historySave')
  await createMeeting(page)
  await expect(page.getByText(/Не удалось сохранить встречу/)).toBeVisible()
  await expect.poll(() => state.saveFailed).toBe(true)
  await expect(saved(page)).toHaveCount(0)
  expect(records.size).toBe(0)
  failures.delete('historySave')
  await button(page, 'Повторить').click()
  await expect(saved(page)).toBeVisible()
  await expect.poll(() => state.saveFailed).toBe(false)
  expect(records.size).toBe(1)
  failures.add('historySave')
  await button(page, '17:00').click()
  await expect(page.getByText(/Не удалось сохранить встречу/)).toBeVisible()
  await expect(button(page, '17:00')).toHaveAttribute('aria-pressed', 'true')
  failures.delete('historySave')
  await button(page, 'Повторить').click()
  await expect(saved(page)).toBeVisible()
  await page.reload()
  await openRecord(page, title).click()
  await expect(button(page, '17:00')).toHaveAttribute('aria-pressed', 'true')
  expect(new Set(saveIds).size).toBe(1)
})

test('Поздний ответ на сохранение 16:00 не затирает более свежий выбор 17:00', async ({ page }) => {
  const { records, delayWrite, saveIds, state } = await start(page)
  await createMeeting(page)
  await expect(saved(page)).toBeVisible()
  const writes = saveIds.length
  const release = delayWrite()
  try {
    await button(page, '16:00').click()
    await expect.poll(() => saveIds.length).toBe(writes + 1)
    await expect.poll(() => state.autosaving).toBe(true)
    await button(page, '17:00').click()
    await expect(button(page, '17:00')).toHaveAttribute('aria-pressed', 'true')
    await expect(saved(page)).toHaveCount(0)
  } finally { release() }
  await expect(saved(page)).toBeVisible()
  await expect.poll(() => state.autosaving).toBe(false)
  expect(records.size).toBe(1)
  await page.reload()
  await openRecord(page, title).click()
  await showPanel(page, 'Для чата')
  await expect(message(page)).toContainText('17:00')
  await expect(message(page)).not.toContainText('16:00')
})

test('Ошибки открытия и удаления допускают повтор и сохраняют исходную запись', async ({ page }) => {
  const { records, failures } = await start(page)
  await createMeeting(page)
  await expect(saved(page)).toBeVisible()
  const before = [...records.entries()]
  await page.reload()
  failures.add('historyLoad')
  await openRecord(page, title).click()
  await expect(page.getByText(/Не удалось открыть встречу/)).toBeVisible()
  await expect(heading(page, title)).toHaveCount(0)
  expect([...records.entries()]).toEqual(before)
  failures.delete('historyLoad')
  await button(page, 'Повторить').click()
  await expect(heading(page, title)).toBeVisible()
  failures.add('historyDelete')
  await openRecord(page, title).hover()
  await removeRecord(page, title).click()
  await button(page, 'Удалить').click()
  await expect(page.getByText(/Не удалось удалить встречу/)).toBeVisible()
  await expect(heading(page, title)).toBeVisible()
  expect([...records.entries()]).toEqual(before)
  failures.delete('historyDelete')
  await button(page, 'Повторить').click()
  await expect(button(page, 'Вставить текст')).toBeVisible()
  await expect.poll(() => records.size).toBe(0)
})

test('Недоступный список и повреждённый протокол не затирают текущую встречу', async ({ page }) => {
  const { records, failures } = await start(page)
  await createMeeting(page)
  await expect(saved(page)).toBeVisible()
  const [record] = records.values()
  record.payload = '{"version":99}'
  failures.add('historyList')
  await page.reload()
  await expect(button(page, 'История встреч')).toBeVisible()
  await menu(page)
  await expect(historyPanel(page).getByRole('alert')).toContainText('Не удалось загрузить историю встреч')
  failures.delete('historyList')
  await button(page, 'Повторить').click()
  await expect(openRecord(page, title)).toBeVisible()
  await button(page, 'Открыть пример').click()
  await expect(saved(page)).toBeVisible()
  await button(page, '17:00').click()
  await expect(saved(page)).toBeVisible()
  await openRecord(page, title).click()
  const alert = page.getByRole('dialog', { name: 'Не удалось открыть встречу' })
  await alert.getByRole('button', { name: 'Отмена' }).click()
  await expect(heading(page, sample.title)).toBeVisible()
  await expect(button(page, '17:00')).toHaveAttribute('aria-pressed', 'true')
  expect(records.get(record.summary.id)?.payload).toBe('{"version":99}')
  expect(records.size).toBe(2)
})

test('В узком окне историю можно открыть из меню и шапки без потери черновика', async ({ page }) => {
  await page.setViewportSize({ width: 714, height: 891 })
  await start(page)
  await createMeeting(page)
  await expect(saved(page)).toBeVisible()
  await page.reload()
  const dialog = page.getByRole('dialog', { name: 'История встреч' })
  await expect(button(page, 'Вставить текст')).toBeVisible()
  await expect(dialog).toHaveCount(0)
  await menu(page)
  await expect(dialog).toBeVisible()
  await menu(page)
  await expect(dialog).toBeVisible()
  await page.keyboard.press('Escape')
  await openMaterials(page)
  const draft = 'Анна подготовит расписание к пятнице.'
  await material(page, 1).fill(draft)
  await button(page, 'История встреч').click()
  await openRecord(page, title).click()
  await button(page, 'Отмена').click()
  await expect(material(page, 1)).toHaveValue(draft)
  await expect(heading(page, title)).toHaveCount(0)
})

test('Перетаскивание TXT на диалог истории не открывает редактор под ним', async ({ page }) => {
  await page.setViewportSize({ width: 714, height: 891 })
  await start(page)
  await button(page, 'История встреч').click()
  const dialog = page.getByRole('dialog', { name: 'История встреч' })
  await dialog.drop({
    files: { name: 'Новые заметки.txt', mimeType: 'text/plain', buffer: Buffer.from(notes) },
  })
  await expect(dialog).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(button(page, 'Вставить текст')).toBeVisible()
  await openMaterials(page)
  await expect(material(page, 1)).toHaveValue('')
})

test('Движение панели истории не сбрасывает фокус и черновик при закрытии', async ({ page }) => {
  await page.setViewportSize({ width: 1120, height: 780 })
  await start(page)
  await openMaterials(page)
  await material(page, 1).fill(notes)
  await button(page, 'История встреч').click()
  await expect(historyPanel(page)).toBeVisible()
  await button(page, 'Скрыть панель').click()
  await expect(button(page, 'История встреч')).toBeFocused()
  await expect(page.locator('html')).not.toHaveAttribute('data-motion')
  await expect(material(page, 1)).toHaveValue(notes)
  await expect(historyPanel(page)).toHaveCount(0)
})

test('Сохранённая встреча из 0.3 обновляется только по запросу и остаётся одной записью', async ({ page }) => {
  const { records, saveIds, unexpected } = await start(page)
  const id = 'a9046367-6392-4ed8-bd03-6c8c763d6d10'
  const first = 'Анна отправит договор клиенту.'
  const input = { materials: [first + '\nСтоп, договор пока не отправляем.'] }
  const item = { id: 'm0-l1-s0', kind: 'task', text: first, links: [], sources: [{ material: 0, line: 1, text: first }] }
  const rows = [{ item, versions: [{ kind: item.kind, text: first, question: '' }] }]
  records.set(id, { summary: { id, title, preview: first, date: '', createdAt: 1, updatedAt: 1 },
    payload: JSON.stringify({ version: 1, title, input, recordingNames: [], rows }) })
  await page.reload()
  await openRecord(page, title).click()
  await expect(page.getByRole('article')).toContainText(first)
  await button(page, 'К материалам').click()
  await button(page, 'Обновить разбор').click()
  await button(page, 'Отмена').click()
  expect(saveIds).toEqual([])
  await button(page, 'Обновить разбор').click()
  await button(page, 'Пересобрать').click()
  await expect(page.getByRole('region', { name: 'Нужно проверить 1 пункт' })).toBeVisible()
  await showPanel(page, 'Для чата')
  await expect(message(page)).not.toContainText(first)
  await expect(message(page)).toContainText('Нужно ли отправлять договор клиенту?')
  await expect(saved(page)).toBeVisible()
  expect(saveIds).toEqual([id])
  expect(records.size).toBe(1)
  expect(unexpected).toEqual([])
})
