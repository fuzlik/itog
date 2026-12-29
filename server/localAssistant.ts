import { spawn } from 'node:child_process'
import { accessSync, constants, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, join, resolve } from 'node:path'
import type { Connect, Plugin } from 'vite'
import { checkedSuggestion } from '../shared/suggestion.ts'
export { checkedSuggestion } from '../shared/suggestion.ts'

type Config = { binary: string; model: string }

// No automatic download. The only model discovered without configuration
// is the local Llama 3.2 3B model, via Ollama's installed manifest.
export function findConfig(): Config | undefined {
  if (process.platform === 'win32' || process.env.ITOG_MODEL === 'off') return
  const binary = process.env.PATH?.split(delimiter).filter(Boolean).map(dir => join(dir, 'llama-completion')).find(path => {
    try { accessSync(path, constants.X_OK); return statSync(path).isFile() } catch { return false }
  })
  if (!binary) return
  try {
    let model = process.env.ITOG_MODEL
    if (!model) {
      const base = join(homedir(), '.ollama', 'models')
      const manifest = JSON.parse(readFileSync(join(base, 'manifests/registry.ollama.ai/library/llama3.2/3b'), 'utf8'))
      const digest = manifest.layers.find((l: {mediaType: string}) => l.mediaType === 'application/vnd.ollama.image.model')?.digest
      if (!/^sha256:[a-f0-9]{64}$/.test(digest)) return
      model = join(base, 'blobs', digest.replace(':', '-'))
    }
    if (statSync(model).isFile()) return { binary: resolve(binary), model: resolve(model) }
  } catch { /* Optional local model unavailable. */ }
}

function complete(config: Config, text: string, question: boolean, signal: AbortSignal) {
  // Plain text via stdin only. No shell, tools, files, prompt logs or network.
  const prompt = [
    'Ты редактор деловых сообщений. Сократи фразу в кавычках на русском языке. Удали вводные слова и повторы.',
    question ? 'Оставь вопрос вопросом. Не отвечай на него.' : 'Сохрани тип высказывания.',
    'Сохрани исходные имена, числа, даты, отрицания и смысл. Верни одну строку без пояснений.',
    'Фраза: «' + text.replaceAll('<|', '‹|').replace(/\s+/gu, ' ') + '»', 'Краткая версия:',
  ].join('\n')
  return new Promise<string>((resolve, reject) => {
    const child = spawn(config.binary, [
      '--offline','--conversation','--single-turn','--simple-io','--no-display-prompt','--no-warmup',
      '--no-escape','-f','/dev/stdin','--temp','0','-n','256','-c','2048','-m',config.model,
    ], { signal, timeout: 25_000, stdio: ['pipe','pipe','ignore'] })
    let output = ''
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', chunk => {
      output += chunk
      if (output.length > 10_000) child.kill()
    })
    child.on('error', reject)
    child.on('close', code => code === 0 ? resolve(output) : reject(new Error('Model unavailable')))
    child.stdin.on('error', () => child.kill())
    child.stdin.end(prompt, 'utf8')
  })
}

function assistantMiddleware(): Connect.NextHandleFunction {
  const config = findConfig()
  let busy = false
  return async (req, res, next) => {
    if (req.url !== '/api/shorten') return next()
    const reply = (code: number, data: object) => {
      res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
      res.end(JSON.stringify(data))
    }
    if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(req.headers.host ?? '')) return reply(403, {})
    if (req.method === 'GET') return reply(200, { available: Boolean(config) })
    if (req.method !== 'POST' || req.headers.origin !== 'http://' + req.headers.host ||
        req.headers['content-type'] !== 'application/json') return reply(403, {})
    if (!config) return reply(503, {})
    if (busy) return reply(429, {})
    let body
    try {
      let raw = ''
      req.setEncoding('utf8')
      for await (const chunk of req) {
        raw += chunk
        if (raw.length > 6400) return reply(413, {})
      }
      body = JSON.parse(raw)
    } catch { return reply(400, {}) }
    if (typeof body?.text !== 'string' || !body.text.trim() || body.text.length > 1000 ||
        !['question','decision','task'].includes(body.kind)) return reply(400, {})
    if (busy) return reply(429, {})
    busy = true
    const controller = new AbortController()
    res.on('close', () => { if (!res.writableEnded) controller.abort() })
    try {
      const question = body.kind === 'question' || body.text.trim().endsWith('?')
      const value = await complete(config, body.text, question, controller.signal)
      const suggestion = checkedSuggestion(body.text, value, question)
      reply(suggestion ? 200 : 422, { suggestion })
    } catch { if (!res.destroyed) reply(503, {}) }
    finally { busy = false }
  }
}

export function localAssistant(): Plugin {
  return {
    name: 'itog-local-assistant',
    configureServer(server) { server.middlewares.use(assistantMiddleware()) },
    configurePreviewServer(server) { server.middlewares.use(assistantMiddleware()) },
  }
}
