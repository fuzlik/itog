import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { AudioProgress } from '../src/audio.ts'
import { example } from '../src/input/draft.ts'
import { runWorker } from '../mac/worker.ts'

type Command = { action: string; id: string; size: number; data: string }
const host = { async postMessage(_command: Command): Promise<unknown> { throw new Error('Unexpected request') } }
const events = Object.assign(new EventTarget(), { webkit: { messageHandlers: { itog: host } } })

// Node provides File and Blob but no FileReader or WebKit host.
class Reader {
  result = ''
  onload?: () => void
  async readAsDataURL(blob: Blob) {
    this.result = 'data:application/octet-stream;base64,' + Buffer.from(await blob.arrayBuffer()).toString('base64')
    this.onload?.()
  }
}

Object.assign(globalThis, { window: events, FileReader: Reader })
const { transcribe } = await import('../src/audio.ts')
const { suggest } = await import('../src/analysis.ts')
const transcript = { text: '[00:00] Решили открыть бету.', duration: 10 }
const file = new File(['abc'], 'пример.wav')
function progress(id: string) {
  events.dispatchEvent(new CustomEvent('itog-progress', { detail: { id, stage: 'recognize', percent: 45 } }))
}

test('macOS передаёт порции по очереди, отсеивает чужой и запоздалый прогресс', async t => {
  const bytes = Uint8Array.from({ length: 800_001 }, (_, i) => i % 256)
  const chunks: Buffer[] = []
  const actions: string[] = []
  const updates: AudioProgress[] = []
  let id = ''
  let pending = false
  t.mock.method(host, 'postMessage', async (command: Command) => {
    assert.equal(pending, false)
    pending = true
    await new Promise(resolve => setImmediate(resolve))
    pending = false
    actions.push(command.action)
    if (command.action === 'begin') {
      id = command.id
      assert.ok(id)
      assert.equal(command.size, bytes.length)
    }
    assert.equal(command.id, id)
    if (command.action === 'chunk') {
      assert.ok(command.data.length <= 512 * 1024)
      chunks.push(Buffer.from(command.data, 'base64'))
    }
    if (command.action === 'transcribe') {
      progress('other')
      progress(id)
      return transcript
    }
    return true
  })
  const result = await transcribe(new File([bytes], 'образец.m4a'), new AbortController().signal, p => updates.push(p))
  progress(id)
  assert.deepEqual(result, transcript)
  assert.deepEqual(actions, ['begin', 'chunk', 'chunk', 'chunk', 'transcribe'])
  assert.deepEqual(Buffer.concat(chunks), Buffer.from(bytes))
  assert.deepEqual(updates.filter(p => p.stage === 'recognize'), [{ stage: 'recognize', percent: 45 }])
  assert.equal(updates.filter(p => p.stage === 'upload').at(-1)?.percent, 100)
})

for (const stage of ['begin', 'chunk', 'transcribe']) {
  test('macOS отменяет ожидание ' + stage + ' без продолжения после позднего ответа', async t => {
    const abort = new AbortController()
    const actions: string[] = []
    let finish!: (value: unknown) => void
    let id = ''
    t.mock.method(host, 'postMessage', async (command: Command) => {
      if (!id) id = command.id
      assert.equal(command.id, id)
      actions.push(command.action)
      if (command.action === stage) {
        setImmediate(() => abort.abort())
        return new Promise(resolve => { finish = resolve })
      }
      return true
    })
    await assert.rejects(transcribe(file, abort.signal, () => {}), { name: 'AbortError' })
    finish(stage === 'transcribe' ? transcript : true)
    await new Promise(resolve => setImmediate(resolve))
    const path = ['begin', 'chunk', 'transcribe']
    assert.deepEqual(actions, [...path.slice(0, path.indexOf(stage) + 1), 'cancel'])
    await assert.rejects(transcribe(file, abort.signal, () => {}), { name: 'AbortError' })
    assert.equal(actions.at(-1), 'cancel')
  })
}

test('ошибка передачи освобождает файл и позволяет повторить с другим id', async t => {
  const ids = new Set<string>()
  const actions: string[] = []
  t.mock.method(host, 'postMessage', async ({ action, id }: Command) => {
    ids.add(id)
    actions.push(action)
    if (action === 'chunk' && ids.size === 1) throw new Error('storage')
    return action === 'transcribe' ? transcript : true
  })
  const signal = new AbortController().signal
  await assert.rejects(transcribe(file, signal, () => {}), /свободное место/u)
  assert.deepEqual(actions, ['begin', 'chunk', 'cancel'])
  assert.deepEqual(await transcribe(file, signal, () => {}), transcript)
  assert.equal(ids.size, 2)
})

test('macOS не показывает инструкцию для сервера при отсутствии распознавания', async t => {
  t.mock.method(host, 'postMessage', () => Promise.reject('unavailable'))
  await assert.rejects(transcribe(file, new AbortController().signal, () => {}), /Перезапустите «Итог»/u)
})

test('локальный разбор без Worker учитывает отмену и пустую запись', async () => {
  const controller = new AbortController()
  const pending = runWorker(example, controller.signal, false)
  controller.abort()
  await assert.rejects(pending, { name: 'AbortError' })
  const signal = new AbortController().signal
  const items = await runWorker(example, signal, false)
  assert.deepEqual(items.find(item => item.conflict)?.conflict?.options.map(option => option.label), ['16:00', '17:00'])
  const empty = { materials: ['Всем привет.'] }
  assert.deepEqual(await runWorker(empty, signal, true), [])
  await assert.rejects(runWorker(empty, signal, false), /Не нашлось решений/u)
})

test('предложение macOS проверяется на сохранение срока и вопроса', async t => {
  const prompt = 'Кто сможет проверить макет до 17:00?'
  let reply = '«Кто проверит макет до 17:00?» [end of text]'
  t.mock.method(host, 'postMessage', async () => reply)
  assert.equal(await suggest(prompt, 'task'), 'Кто проверит макет до 17:00?')
  reply = 'Кто проверит макет до 16:00?'
  await assert.rejects(suggest(prompt, 'question'), /с сохранением деталей/u)
  reply = 'Кто проверит макет до 17:00.'
  await assert.rejects(suggest(prompt, 'task'), /с сохранением деталей/u)
})
