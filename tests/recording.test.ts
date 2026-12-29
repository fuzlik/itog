import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { audioService } from '../server/recording.ts'
import { AUDIO_LIMIT, isRecording, transcribe } from '../src/audio.ts'

async function localEndpoint(t: TestContext, root: string) {
  const service = audioService(root)
  const server = createServer((req, res) => {
    service.middleware(req, res, () => { res.writeHead(404).end() })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    service.stop()
    server.closeAllConnections()
    server.close()
  })
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  const origin = 'http://127.0.0.1:' + address.port
  const url = origin + '/api/transcribe'
  const headers = { origin, 'content-type': 'application/octet-stream' }
  return { url, headers }
}

test('Audio file validation also happens before reading or uploading a file', async () => {
  const submit = (file: File) => transcribe(file, new AbortController().signal, () => assert.fail('upload started'))
  for (const name of ['запись.WAV', 'audio.Opus', 'март.m4a', 'meet.MKV']) {
    assert.ok(isRecording(new File([], name)))
  }
  await assert.rejects(submit(new File([], 'empty.mp3')), /пуста/)
  await assert.rejects(submit(new File(['x'], 'image.mp3.png')), /формат/)
  await assert.rejects(submit({ name: 'large.wav', size: AUDIO_LIMIT + 1 } as File), /до 1 ГиБ/)
})

test('Recording endpoint refuses other origins and returns no-store when audio is unavailable', async t => {
  const { url, headers } = await localEndpoint(t, join(process.cwd(), 'tests', 'fixtures'))
  const status = await fetch(url)
  assert.deepEqual(await status.json(), { available: false })
  assert.equal(status.headers.get('cache-control'), 'no-store')
  const submit = (options: HeadersInit) => fetch(url, { method: 'POST', headers: options, body: 'sample' })
  for (const options of [{ ...headers, origin: 'https://example.org' }, { ...headers, 'content-type': 'text/plain' }, {}]) {
    const rejected = await submit(options)
    assert.equal(rejected.status, 403)
  }
  const offline = await submit(headers)
  assert.equal(offline.status, 503)
  assert.deepEqual(await offline.json(), { error: 'unavailable' })
})

test('Real backend rejects empty, damaged and silent recordings without returning a transcript', async t => {
  if (!existsSync('local-data/audio/venv/bin/python') || process.env.ITOG_AUDIO === 'off') return t.skip('Run npm run setup:audio')
  const { url, headers } = await localEndpoint(t, process.cwd())
  const status = await fetch(url)
  assert.deepEqual(await status.json(), { available: true })
  const submit = (body: Uint8Array<ArrayBuffer>) => fetch(url, { method: 'POST', headers, body })
  const empty = await submit(new Uint8Array())
  assert.equal(empty.status, 400)
  const bad = await submit(new TextEncoder().encode('not a recording'))
  assert.match(await bad.text(), /"error":"invalid"/)
  // 1 s of quiet mono PCM, generated locally without fixtures or network access.
  const pcm = Buffer.alloc(44 + 32_000)
  pcm.write('RIFF')
  pcm.writeUInt32LE(pcm.length - 8, 4)
  pcm.write('WAVEfmt ', 8)
  pcm.writeUInt32LE(16, 16)
  pcm.writeUInt16LE(1, 20)
  pcm.writeUInt16LE(1, 22)
  pcm.writeUInt32LE(16000, 24)
  pcm.writeUInt32LE(32000, 28)
  pcm.writeUInt16LE(2, 32)
  pcm.writeUInt16LE(16, 34)
  pcm.write('data', 36)
  pcm.writeUInt32LE(pcm.length - 44, 40)
  const silent = await submit(pcm)
  assert.equal(silent.headers.get('cache-control'), 'no-store')
  const events = (await silent.text()).trim().split('\n').map(line => JSON.parse(line))
  assert.equal(events[0].stage, 'decode')
  assert.ok(events.some(e => e.stage === 'recognize'))
  assert.deepEqual(events.at(-1), { error: 'silent' })
  assert.ok(events.every(e => !('text' in e)))
})
