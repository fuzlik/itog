import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { button, material, message, openMaterials, pasteOutside, showPanel } from './navigation.ts'

const notes = 'Нина проверит макет к 18:30.'

async function upload(page: Page, file: string | { name: string, mimeType: string, buffer: Buffer }) {
  const chooser = page.waitForEvent('filechooser')
  await button(page, 'Загрузить запись').click()
  await (await chooser).setFiles(file)
}

test('Пустая запись отклоняется до отправки файла, заметки остаются', async ({ page }) => {
  let posts = 0
  page.on('request', request => { if (request.method() === 'POST') posts++ })
  await page.goto('/')
  await openMaterials(page)
  await material(page, 1).fill(notes)
  await upload(page, { name: 'empty.wav', mimeType: 'audio/wav', buffer: Buffer.alloc(0) })
  await expect(page.getByRole('alert')).toContainText('Запись пуста')
  await expect(material(page, 1)).toHaveValue(notes)
  expect(posts).toBe(0)
})

test.describe('Локальное распознавание GigaAM', () => {
  test.use({ permissions: ['clipboard-write'] })
  test.describe.configure({ mode: 'default', timeout: 60_000 })
  let folder: string
  let speech: string
  let silence: string

  test.beforeAll(async ({ request }) => {
    test.skip(process.platform !== 'darwin', 'Для синтеза вымышленной встречи нужна macOS.')
    const voices = spawnSync('say', ['-v', '?'], { encoding: 'utf8' })
    test.skip(!/^Milena\s/m.test(voices.stdout ?? ''), 'Не установлен голос Milena.')
    test.skip(spawnSync('ffmpeg', ['-version']).status !== 0, 'Не установлен ffmpeg.')
    const status = await request.get('/api/transcribe')
    expect(status.ok()).toBe(true)
    test.skip((await status.json()).available === false, 'Локальная модель GigaAM недоступна.')

    folder = await mkdtemp(join(tmpdir(), 'itog-audio-test-'))
    const voice = join(folder, 'source.aiff')
    speech = join(folder, 'pilot.m4a')
    silence = join(folder, 'silence.wav')
    const script = 'Коллеги, всем привет. [[slnc 650]] Решили запустить сайт в пятницу. ' +
      '[[slnc 850]] Анна подготовит отчёт завтра. [[slnc 950]] Кто проверит макет?'
    execFileSync('say', ['-v', 'Milena', '-r', '165', '-o', voice, script], { timeout: 15_000 })
    execFileSync('ffmpeg', ['-v', 'error', '-i', voice, '-c:a', 'aac', '-b:a', '128k', speech])
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'anullsrc=r=16000:cl=mono', '-t', '2', silence])
  })

  test.afterAll(async () => {
    if (folder) await rm(folder, { recursive: true, force: true })
  })

  test('Загрузка с главного экрана сразу открывает протокол без выдуманной даты', async ({ page }) => {
    await page.goto('/')
    await upload(page, speech)
    await expect(page.getByRole('progressbar')).toBeVisible()
    await expect(button(page, 'Протокол')).toHaveAttribute('aria-pressed', 'true', { timeout: 30_000 })
    await expect(page.getByRole('heading', { level: 1, name: 'Итоги встречи' })).toBeVisible()
    await expect(page.getByRole('article')).toHaveCount(3)
    await expect(button(page, 'Скачать протокол')).toBeEnabled()
    await showPanel(page, 'Расшифровка')
    const sources = page.getByRole('region', { name: 'Исходные материалы' })
    await expect(sources).toContainText(/Анна подготовит отч[её]т завтра/i)
    await expect(sources).toContainText(/всем привет/i)
    await expect(sources.getByRole('button', { name: /Слушать с 00:/ }).first()).toBeVisible()
    await showPanel(page, 'Для чата')
    await expect(message(page)).toContainText(/Анна подготовит отч[её]т завтра/)
    await expect(message(page)).not.toContainText(/всем привет|00:\d\d/i)
  })

  test('Перетаскивание записи на главную открывает итог и исходную расшифровку', async ({ page }) => {
    await page.goto('/')
    await page.getByRole('main').drop({ files: speech })
    await expect(page.getByRole('progressbar')).toBeVisible()
    await expect(button(page, 'Протокол')).toHaveAttribute('aria-pressed', 'true', { timeout: 30_000 })
    await expect(page.getByRole('article')).toHaveCount(3)
    await button(page, 'К материалам').click()
    await expect(material(page, 1)).toHaveValue(/\[00:\d\d\] Анна подготовит/)
    await expect(material(page, 2)).toHaveCount(0)
  })

  test('M4A → цитата с воспроизведением, сообщение в другом документе и протокол TXT', async ({ page, baseURL }) => {
    const destinations: string[] = []
    const uploads: string[] = []
    page.context().on('request', request => {
      if (/^https?:/.test(request.url())) destinations.push(new URL(request.url()).origin)
      if (request.method() === 'POST') uploads.push(request.url())
    })
    page.on('websocket', socket => destinations.push(new URL(socket.url()).origin.replace(/^ws/, 'http')))
    await page.goto('/')
    await openMaterials(page)
    await page.getByLabel('Название встречи').fill('Запуск сайта')
    await page.getByLabel('Дата встречи').fill('2026-03-12')
    await upload(page, speech)
    await expect(page.getByRole('progressbar')).toBeVisible()
    await expect(button(page, 'Протокол')).toHaveAttribute('aria-pressed', 'true', { timeout: 30_000 })
    await expect(page.getByRole('heading', { level: 1, name: 'Запуск сайта' })).toBeVisible()
    await expect(page.getByRole('article')).toHaveCount(3)

    await button(page, /Показать цитаты.*Анна/).click()
    const quote = page.getByRole('blockquote')
    await expect(quote).toContainText(/Анна подготовит отч[её]т завтра/i)
    const listen = quote.getByRole('button', { name: /^Слушать с 00:/ })
    const stamp = await listen.innerText()
    const start = Number(stamp.split(':')[1])
    expect(start).toBeGreaterThan(0)
    await listen.click()
    const player = page.locator('audio')
    const time = () => player.evaluate(audio => (audio as HTMLAudioElement).currentTime)
    await expect.poll(time).toBeGreaterThan(start)
    expect(await time()).toBeLessThan(start + 2)
    await button(page, 'Пауза').click()
    await expect(player).toHaveJSProperty('paused', true)

    const chat = await pasteOutside(page)
    expect(chat).toMatch(/^Запуск сайта · 12 марта\n\nРешили запустить сайт в пятницу\.\n\nАнна подготовит отч[её]т 13 марта\.\n\nНужно уточнить\n• Кто проверит макет\?$/)

    const download = page.waitForEvent('download')
    await button(page, 'Скачать протокол').click()
    const file = await download
    expect(file.suggestedFilename()).toBe('Протокол — Запуск сайта — 2026-03-12.txt')
    const protocol = await readFile(await file.path(), 'utf8')
    expect(protocol).toBe([
      'Запуск сайта · 12 марта 2026',
      'Решения\n• Решили запустить сайт в пятницу.',
      'Задачи\n• ' + chat.split('\n\n')[2],
      'Открытые вопросы\n• Кто проверит макет?',
    ].join('\n\n'))

    await button(page, 'К материалам').click()
    await expect(page.getByRole('main').getByText(/^pilot\.m4a · 00:\d{2}$/)).toBeVisible()
    const transcript = await material(page, 1).inputValue()
    expect(transcript).toContain('[' + stamp + '] Анна подготовит')
    expect(transcript).toMatch(/\[00:\d\d\] Кто проверит макет/i)
    await button(page, 'Вернуться к итогу').click()
    await expect(button(page, 'Для чата')).toHaveAttribute('aria-pressed', 'true')
    await expect(message(page)).toHaveText(chat)
    expect(uploads).toEqual([baseURL + '/api/transcribe'])
    expect([...new Set(destinations)]).toEqual([baseURL])
  })

  test('Битый файл и тишина дают разные ошибки без потери заметок', async ({ page }) => {
    await page.goto('/')
    await openMaterials(page)
    await material(page, 1).fill(notes)
    await upload(page, { name: 'broken.mp3', mimeType: 'audio/mpeg', buffer: Buffer.from('not audio') })
    await expect(page.getByRole('alert')).toContainText('Не удалось прочитать запись')
    await expect(button(page, 'Повторить распознавание')).toBeEnabled()
    await expect(material(page, 1)).toHaveValue(notes)
    await upload(page, silence)
    await expect(page.getByRole('alert')).toContainText('не удалось распознать речь', { timeout: 30_000 })
    await expect(button(page, 'Повторить распознавание')).toBeEnabled()
    await expect(material(page, 1)).toHaveValue(notes)
    await expect(material(page, 2)).toHaveCount(0)
    await expect(button(page, 'Протокол')).not.toBeVisible()
  })

  test('Отмена сохраняет прежний итог, повтор добавляет расшифровку вторым источником', async ({ page }) => {
    await page.goto('/')
    await openMaterials(page)
    await material(page, 1).fill(notes)
    await button(page, 'Собрать итог').click()
    await showPanel(page, 'Для чата')
    await expect(message(page)).toHaveText(notes)
    await button(page, 'К материалам').click()
    await upload(page, speech)
    await button(page, 'Распознать запись').click()
    await expect(page.getByRole('progressbar')).toBeVisible()
    await button(page, 'Отменить распознавание').click()
    await expect(page.getByRole('status')).toContainText('Распознавание отменено')
    await expect(material(page, 1)).toHaveValue(notes)
    await expect(material(page, 2)).toHaveCount(0)
    await button(page, 'Вернуться к итогу').click()
    await expect(button(page, 'Для чата')).toHaveAttribute('aria-pressed', 'true')
    await expect(message(page)).toHaveText(notes)
    await button(page, 'К материалам').click()
    await button(page, 'Повторить распознавание').click()
    await button(page, 'Распознать запись').click()
    await expect(button(page, 'Протокол')).toHaveAttribute('aria-pressed', 'true', { timeout: 30_000 })
    await showPanel(page, 'Для чата')
    await expect(message(page)).toContainText(notes)
    await expect(message(page)).toContainText(/Анна подготовит отч[её]т завтра/)
    await button(page, 'К материалам').click()
    await expect(material(page, 1)).toHaveValue(notes)
    await expect(material(page, 2)).toHaveValue(/\[00:\d\d\] Анна подготовит/)
    await button(page, 'Очистить').click()
    await button(page, 'Начать заново').click()
    await openMaterials(page)
    await expect(material(page, 1)).toHaveValue('')
    await expect(material(page, 2)).toHaveCount(0)
    await expect(page.locator('audio')).toHaveCount(0)
  })
})
