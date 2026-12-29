import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, open, rmdir, unlink } from 'node:fs/promises'
import type { IncomingMessage } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import type { Connect, Plugin, PreviewServer, ViteDevServer } from 'vite'
import { AUDIO_LIMIT } from '../src/audio.ts'

const modelFiles = ['venv/bin/python', 'model.int8.onnx', 'silero_vad.onnx', 'tokens.txt']
const maxJobTime = 45 * 60_000
const loopback = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1'])

// MP4/M4A can store the index at the end. Use a seekable descriptor with no
// directory entry so even an interrupted upload leaves no file to find later.
async function scratch() {
  const dir = await mkdtemp(join(tmpdir(), 'itog-'))
  const name = join(dir, 'input')
  try {
    const file = await open(name, 'wx+', 0o600)
    try {
      await unlink(name)
      return file
    } catch (error) {
      await file.close()
      throw error
    }
  } finally { await rmdir(dir) }
}

async function receive(req: IncomingMessage, signal: AbortSignal) {
  const file = await scratch()
  try {
    let written = 0
    for await (const chunk of req.iterator({ destroyOnReturn: false })) {
      signal.throwIfAborted()
      if (written + chunk.length > AUDIO_LIMIT) { await file.close(); return 'large' }
      for (let offset = 0; offset < chunk.length;) {
        const { bytesWritten } = await file.write(chunk, offset, chunk.length - offset, written)
        if (!bytesWritten) throw new Error('storage')
        written += bytesWritten
        offset += bytesWritten
      }
    }
    if (!written || !req.complete) { await file.close(); return 'invalid' }
    return file
  } catch (reason) {
    await file.close()
    throw reason
  }
}

function terminateGroup(pid?: number) {
  if (!pid) return
  // The decoder belongs to the same job. Do not leave ffmpeg running on cancel.
  try { process.kill(-pid, 'SIGKILL') } catch { /* Already finished. */ }
}

export function audioService(root: string) {
  const folder = join(root, 'local-data', 'audio')
  const python = join(folder, 'venv/bin/python')
  const worker = join(root, 'server', 'transcribe.py')
  let pending: AbortController | undefined
  let checked: Promise<boolean> | undefined

  function available() {
    if (process.env.ITOG_AUDIO === 'off' || process.platform === 'win32' ||
        !modelFiles.every(name => existsSync(join(folder, name)))) return Promise.resolve(false)
    return checked ??= new Promise<boolean>(resolve => {
      const check = spawn(python, ['-IB', worker, '--check'], {
        timeout: 25_000, stdio: ['ignore', 'pipe', 'ignore'],
      })
      let output = ''
      check.stdout.on('data', chunk => { output += chunk })
      check.on('error', () => resolve(false))
      check.on('close', code => {
        try { resolve(code === 0 && JSON.parse(output).available === true) }
        catch { resolve(false) }
      })
    })
  }

  async function recognize(fd: number, signal: AbortSignal, send: (event: object) => void) {
    signal.throwIfAborted()
    const child = spawn(python, ['-IB', worker], {
      detached: true, stdio: [fd, 'pipe', 'ignore'],
    })
    const cancel = () => terminateGroup(child.pid)
    signal.addEventListener('abort', cancel, { once: true })
    const closed = new Promise<boolean>(resolve => {
      child.on('error', () => resolve(false))
      child.on('close', code => resolve(code === 0))
    })
    try {
      const lines = createInterface({ input: child.stdout!, crlfDelay: Infinity })
      let result: object | undefined
      for await (const line of lines) {
        const event = JSON.parse(line)
        if (event.stage === 'recognize' && Number.isFinite(event.percent)) send(event)
        else if (typeof event.text === 'string' && event.duration > 0) result = event
        else if (typeof event.error === 'string') result = { error: event.error }
      }
      if (!await closed || !result) return { error: 'failed' }
      return result
    } finally {
      signal.removeEventListener('abort', cancel)
      if (child.exitCode === null && !child.signalCode) cancel()
    }
  }

  const middleware: Connect.NextHandleFunction = async (req, res, next) => {
    if (req.url !== '/api/transcribe') return next()
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    const reply = (code: number, data: object) => {
      req.resume()
      res.writeHead(code, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(data))
    }
    if (!loopback.has(req.socket.remoteAddress ?? '') ||
        !/^(?:127\.0\.0\.1|localhost)(?::\d+)?$/.test(req.headers.host ?? '')) return reply(403, {})
    if (req.method === 'GET') return reply(200, { available: await available() })
    if (req.method !== 'POST' || req.headers.origin !== 'http://' + req.headers.host ||
        req.headers['content-type'] !== 'application/octet-stream') return reply(403, {})
    if (Number(req.headers['content-length']) > AUDIO_LIMIT) return reply(413, { error: 'large' })
    if (!await available()) return reply(503, { error: 'unavailable' })
    if (res.destroyed) return
    // Cancellation kills the process group immediately. A new job can start
    // while Node is still waiting for the old child's stdio to close.
    if (pending && !pending.signal.aborted) return reply(429, { error: 'busy' })

    const controller = new AbortController()
    pending = controller
    const { signal } = controller
    res.on('close', () => { if (!res.writableEnded) controller.abort() })
    const timeout = setTimeout(() => {
      controller.abort()
      if (!req.complete) req.destroy()
    }, maxJobTime)
    let file
    try {
      const received = await receive(req, signal)
      if (typeof received === 'string') return reply(received === 'large' ? 413 : 400, { error: received })
      file = received
      if (signal.aborted) return
      res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8' })
      const send = (event: object) => { res.write(JSON.stringify(event) + '\n') }
      send({ stage: 'decode', percent: 0 })
      const result = await recognize(file.fd, signal, send)
      res.end(JSON.stringify(signal.aborted ? { error: 'timeout' } : result) + '\n')
    } catch {
      if (!res.destroyed) {
        if (res.headersSent) res.end(JSON.stringify({ error: signal.aborted ? 'timeout' : 'failed' }) + '\n')
        else reply(500, { error: 'storage' })
      }
    } finally {
      clearTimeout(timeout)
      if (pending === controller) pending = undefined
      await file?.close()
    }
  }
  return { middleware, stop: () => pending?.abort() }
}

export function localRecording(): Plugin {
  const mount = (server: ViteDevServer | PreviewServer) => {
    const { middleware, stop } = audioService(server.config.root)
    server.middlewares.use(middleware)
    server.httpServer?.once('close', stop)
  }
  return { name: 'itog-local-recording', configureServer: mount, configurePreviewServer: mount }
}
