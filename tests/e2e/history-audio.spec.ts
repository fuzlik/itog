import { expect, test, type Page } from '@playwright/test'
import type { HistorySummary } from '../../src/mac.ts'
import sample from '../fixtures/meeting.json' with { type: 'json' }
import { button, material, message, openMaterials, showPanel } from './navigation.ts'

const first = {
  file: { name: 'Запуск беты.m4a', mimeType: 'audio/mp4', buffer: Buffer.from('fake-meeting-alpha') },
  text: sample.transcript.map(row => `[${row.at}] ${row.speaker}: ${row.text}`).join('\n'),
  media: { id: '65904837-bec8-4917-a5e8-e3cc88ba0558', duration: 224.75 },
}
const second = {
  file: { name: 'Обсуждение макета.m4a', mimeType: 'audio/mp4', buffer: Buffer.from('fake-meeting-bravo') },
  text: '[00:08] Всем привет.\n[00:32] Анна подготовит макет в пятницу.',
  media: { id: '7c06ec2a-0f76-4940-8290-8d5deb53d291', duration: 61.5 },
}

type Playback = { action: 'playback'; id: string; op: 'play' | 'pause' | 'stop' | 'seek'; seconds?: number }
type Request = Playback | { action: 'info' | 'state' | 'historyList' }
  | { action: 'historyLoad' | 'transcribe' | 'attach' | 'cancel'; id: string }
  | { action: 'begin'; id: string; size: number }
  | { action: 'chunk'; id: string; data: string }
  | { action: 'discardAudio'; keep: string[] }
  | ({ action: 'historySave'; payload: string } & Omit<HistorySummary, 'createdAt' | 'updatedAt'>)

const saved = (page: Page) => page.getByText('Сохранено на Mac', { exact: true })
const player = (page: Page, name: string) => page.getByRole('group', { name: 'Запись ' + name, exact: true })

// This bridge exercises the real upload, analysis and history UI. Synthetic bytes
// identify each fixture. No decoder, system audio or user's files are involved.
async function start(page: Page) {
  const records = new Map<string, { summary: HistorySummary; payload: string }>()
  const uploads = new Map<string, { size: number; bytes: Buffer[] }>()
  const playback: Playback[] = []
  const conversions: string[] = []
  const available = new Set<string>()
  const retained = new Set<string>()
  await page.exposeFunction('itogPostMessage', (request: Request) => {
    switch (request.action) {
      case 'info': return { audio: true, ai: false, theme: null }
      case 'state': return true
      case 'historyList': return [...records.values()].map(item => item.summary)
      case 'historySave': {
        const { id, title, preview, date, payload } = request
        const media = JSON.parse(payload).audio ?? []
        for (const track of media) {
          if (!track) continue
          if (!available.has(track.id)) throw new Error('missing')
          retained.add(track.id)
        }
        const updatedAt = Date.now()
        const createdAt = records.get(id)?.summary.createdAt ?? updatedAt
        const summary = { id, title, preview, date, createdAt, updatedAt }
        records.set(id, { summary, payload })
        return summary
      }
      case 'historyLoad': {
        const item = records.get(request.id)
        if (!item) throw new Error('missing')
        return item.payload
      }
      case 'begin':
        uploads.set(request.id, { size: request.size, bytes: [] })
        return true
      case 'chunk': {
        const upload = uploads.get(request.id)
        if (!upload) throw new Error('invalid')
        upload.bytes.push(Buffer.from(request.data, 'base64'))
        return true
      }
      case 'transcribe':
      case 'attach': {
        const upload = uploads.get(request.id)
        if (!upload) throw new Error('invalid')
        uploads.delete(request.id)
        const bytes = Buffer.concat(upload.bytes)
        const source = [first, second].find(item => item.file.buffer.equals(bytes))
        if (!source || upload.size !== bytes.length) throw new Error('invalid')
        available.add(source.media.id)
        conversions.push(request.action)
        const result = { audioId: source.media.id, duration: source.media.duration }
        return request.action === 'attach' ? result : { ...result, text: source.text }
      }
      case 'cancel': uploads.delete(request.id); return true
      case 'discardAudio':
        for (const id of available) if (!retained.has(id) && !request.keep.includes(id)) available.delete(id)
        return true
      case 'playback':
        if (!available.has(request.id)) throw new Error('missing')
        playback.push(request)
        return true
      default: throw new Error('Unexpected native call')
    }
  })
  await page.addInitScript(() => {
    const postMessage = (request: unknown) => Reflect.get(window, 'itogPostMessage')(request)
    Object.defineProperty(window, 'webkit', { value: { messageHandlers: { itog: { postMessage } } } })
  })
  await page.goto('/')
  await expect(button(page, 'История встреч')).toBeVisible()
  function stored() {
    expect(records.size).toBe(1)
    return [...records.values()][0]
  }
  async function reopen() {
    await page.reload()
    await button(page, 'Открыть встречу „' + stored().summary.title + '“').click()
    await expect(button(page, 'Протокол')).toHaveAttribute('aria-pressed', 'true')
  }
  return { stored, reopen, conversions, playback }
}

async function upload(page: Page, action: string) {
  const chooser = page.waitForEvent('filechooser')
  await button(page, action).click()
  await (await chooser).setFiles(first.file)
}

async function position(page: Page, media: typeof first.media, seconds: number, playing: boolean) {
  await page.evaluate(detail => {
    window.dispatchEvent(new CustomEvent('itog-player', { detail }))
  }, { ...media, position: seconds, playing })
}

test('Запись после перезапуска доступна по метке расшифровки и цитате протокола', async ({ page }) => {
  const { stored, reopen, conversions, playback } = await start(page)
  await upload(page, 'Загрузить запись')
  await expect(saved(page)).toBeVisible()
  const original = stored()
  expect(JSON.parse(original.payload)).toMatchObject({
    audio: [first.media], recordingNames: [first.file.name], input: { materials: [first.text] },
  })
  expect(original.payload).not.toContain(first.file.buffer.toString('base64'))
  expect(original.payload).not.toContain('blob:')
  await reopen()
  const controls = player(page, first.file.name)
  await expect(controls).toBeVisible()
  await showPanel(page, 'Расшифровка')
  await button(page, 'Слушать с 00:32').click()
  await expect.poll(() => playback.at(-1)).toMatchObject({ op: 'play', id: first.media.id, seconds: 32 })
  await position(page, first.media, 35, true)
  await expect(controls.getByRole('slider', { name: 'Позиция воспроизведения' })).toHaveValue('35')
  await controls.getByRole('button', { name: 'Пауза записи' }).click()
  await expect.poll(() => playback.at(-1)).toMatchObject({ op: 'pause', id: first.media.id })
  await position(page, first.media, 35, false)
  await controls.getByRole('button', { name: 'На 10 секунд назад' }).click()
  await expect.poll(() => playback.at(-1)).toMatchObject({ op: 'seek', id: first.media.id, seconds: 25 })
  await position(page, first.media, 25, false)
  await showPanel(page, 'Протокол')
  await button(page, /Показать цитаты.*Саша/).click()
  const quote = page.getByRole('blockquote').filter({ hasText: sample.transcript[3].text })
  await quote.getByRole('button', { name: 'Слушать с 02:47' }).click()
  await expect.poll(() => playback.at(-1)).toMatchObject({ op: 'play', id: first.media.id, seconds: 167 })
  await position(page, first.media, 167, true)
  await expect(quote.getByRole('button', { name: 'Пауза', exact: true })).toBeVisible()
  await button(page, 'К материалам').click()
  await expect.poll(() => playback.at(-1)).toMatchObject({ op: 'pause', id: first.media.id })
  await expect(material(page, 1)).toHaveValue(first.text)
  expect(stored()).toEqual(original)
  expect(conversions).toEqual(['transcribe'])
})

test('Последняя метка двухчасовой расшифровки доступна после смены вкладки', async ({ page }) => {
  const { stored, reopen, playback } = await start(page)
  await upload(page, 'Загрузить запись')
  await expect(saved(page)).toBeVisible()
  const record = stored()
  const snapshot = JSON.parse(record.payload)
  snapshot.input.materials[0] = Array.from({ length: 1200 }, (_, i) =>
    '[' + new Date(i * 6000).toISOString().slice(11, 19) + '] Анна: Реплика ' + (i + 1)).join('\n')
  snapshot.audio[0].duration = 7200
  snapshot.rows = []
  record.payload = JSON.stringify(snapshot)
  await reopen()
  await showPanel(page, 'Расшифровка')
  await showPanel(page, 'Протокол')
  await showPanel(page, 'Расшифровка')
  const lines = page.locator('.rv-transcript p')
  await expect(lines).toHaveCount(1200)
  await lines.last().scrollIntoViewIfNeeded()
  await expect(lines.last()).toContainText('Реплика 1200')
  await lines.last().getByRole('button', { name: 'Слушать с 01:59:54' }).click()
  await expect.poll(() => playback.at(-1)).toMatchObject({ op: 'play', id: first.media.id, seconds: 7194 })
})

test('У старого протокола можно прикрепить оригинал без повторного распознавания и потери правок', async ({ page }) => {
  const { stored, reopen, playback, conversions } = await start(page)
  await openMaterials(page)
  await material(page, 1).fill(first.text)
  await button(page, 'Собрать итог').click()
  await expect(saved(page)).toBeVisible()
  const item = page.getByRole('article').filter({ hasText: /Саша подготовит/ })
  await item.getByRole('button', { name: 'Изменить' }).click()
  const edit = 'Саша подготовит приглашение к 17:00 сегодня.'
  await page.getByLabel('Текст пункта').fill(edit)
  await button(page, 'Сохранить').click()
  await expect(saved(page)).toBeVisible()
  const legacy = stored()
  const snapshot = JSON.parse(legacy.payload)
  delete snapshot.audio
  snapshot.recordingNames = [first.file.name]
  legacy.payload = JSON.stringify(snapshot)
  await reopen()
  await expect(page.getByText(first.file.name, { exact: false })).toBeVisible()
  await showPanel(page, 'Расшифровка')
  const materials = page.getByRole('region', { name: 'Исходные материалы' })
  await expect(materials.getByText('02:47', { exact: true })).toBeVisible()
  await expect(button(page, 'Слушать с 02:47')).toHaveCount(0)
  await upload(page, 'Прикрепить запись')
  await expect(player(page, first.file.name).getByRole('slider')).toBeVisible()
  await expect(saved(page)).toBeVisible()
  expect(stored().summary.id).toBe(legacy.summary.id)
  expect(JSON.parse(stored().payload)).toMatchObject({ audio: [first.media], input: snapshot.input, rows: snapshot.rows })
  await reopen()
  await showPanel(page, 'Для чата')
  await expect(message(page)).toContainText(edit)
  await showPanel(page, 'Расшифровка')
  await button(page, 'Слушать с 02:47').click()
  await expect.poll(() => playback.at(-1)).toMatchObject({ op: 'play', id: first.media.id, seconds: 167 })
  expect(conversions).toEqual(['attach'])
})

test('Две записи с одинаковым временем запускают каждая свой фрагмент после перезапуска', async ({ page }) => {
  const { stored, reopen, playback, conversions } = await start(page)
  await upload(page, 'Загрузить запись')
  await expect(saved(page)).toBeVisible()
  const id = stored().summary.id
  await button(page, 'К материалам').click()
  await button(page, 'Добавить источник').click()
  await page.locator('#import-1').setInputFiles(second.file)
  await button(page, 'Распознать запись').click()
  await expect(saved(page)).toBeVisible()
  expect(stored().summary.id).toBe(id)
  expect(JSON.parse(stored().payload)).toMatchObject({
    audio: [first.media, second.media], recordingNames: [first.file.name, second.file.name],
  })
  await reopen()
  await showPanel(page, 'Расшифровка')
  const stamps = button(page, 'Слушать с 00:32')
  await expect(stamps).toHaveCount(2)
  await stamps.nth(1).click()
  await expect.poll(() => playback.at(-1)).toMatchObject({ op: 'play', id: second.media.id, seconds: 32 })
  await position(page, second.media, 32, true)
  await expect(player(page, second.file.name).getByRole('button', { name: 'Пауза записи' })).toBeVisible()
  await stamps.first().click()
  await expect.poll(() => playback.slice(-2)).toMatchObject([
    { op: 'pause', id: second.media.id },
    { op: 'play', id: first.media.id, seconds: 32 },
  ])
  await position(page, second.media, 33.25, false)
  await position(page, first.media, 32, true)
  await player(page, second.file.name).getByRole('button', { name: 'Продолжить воспроизведение' }).click()
  await expect.poll(() => playback.slice(-2)).toMatchObject([
    { op: 'pause', id: first.media.id },
    { op: 'play', id: second.media.id, seconds: 33.25 },
  ])
  expect(conversions).toEqual(['transcribe', 'transcribe'])
})

test('Заметки перед записью не сдвигают привязку к аудио во втором источнике', async ({ page }) => {
  const { stored, reopen, playback } = await start(page)
  await openMaterials(page)
  await material(page, 1).fill(sample.notes.map(row => row.text).join('\n'))
  await page.getByLabel('Дата встречи').fill(sample.date)
  await page.locator('#import-0').setInputFiles(first.file)
  await expect(saved(page)).toBeVisible()
  await button(page, '17:00').click()
  await expect(saved(page)).toBeVisible()
  expect(JSON.parse(stored().payload)).toMatchObject({
    audio: [null, first.media], recordingNames: ['', first.file.name],
  })
  await reopen()
  await expect(button(page, '17:00')).toHaveAttribute('aria-pressed', 'true')
  await button(page, /Показать цитаты.*Саша/).click()
  await button(page, 'Слушать с 02:47').click()
  await expect.poll(() => playback.at(-1)).toMatchObject({ op: 'play', id: first.media.id, seconds: 167 })
})
