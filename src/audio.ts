import { errorCode, mac } from './mac.ts'
import { transcribeOnMac } from './macAudio.ts'

export const AUDIO_LIMIT = 1024 ** 3
export const AUDIO_ACCEPT = '.wav,.mp3,.m4a,.aac,.ogg,.opus,.flac,.webm,.mp4,.mov,.mkv'
export const MATERIAL_ACCEPT = '.txt,.md,text/plain,text/markdown,' + AUDIO_ACCEPT
export type AudioProgress = { stage: 'upload' | 'decode' | 'recognize' | 'archive'; percent: number }
export type Transcript = { text: string; duration: number; audioId?: string }

export function isRecording(file: File) {
  return AUDIO_ACCEPT.split(',').some(ext => file.name.toLowerCase().endsWith(ext))
}

const unavailable = mac
  ? 'Распознавание речи недоступно. Перезапустите «Итог» или вставьте готовую расшифровку.'
  : 'GigaAM недоступна. Выполните npm run setup:audio в папке «Итога» и перезапустите локальный сервер.'
const errors: Record<string, string> = {
  unavailable,
  busy: 'Сейчас распознаётся другая запись. Повторите после её завершения.',
  large: 'Выберите файл размером до 1 ГиБ.',
  long: 'Запись длиннее двух часов. Разделите её на части и загрузите по очереди.',
  invalid: 'Не удалось прочитать запись. Проверьте, что файл открывается и содержит звуковую дорожку.',
  silent: 'В записи не удалось распознать речь. Проверьте звук или выберите другой файл.',
  timeout: 'Распознавание заняло слишком много времени. Повторите с более коротким фрагментом.',
  storage: 'Не удалось прочитать файл локально. Проверьте свободное место на диске.',
  failed: 'Не удалось распознать запись. Попробуйте ещё раз.',
}

function localServer() {
  return location.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(location.hostname)
}

function request(options: RequestInit) {
  if (!localServer()) throw new Error('Для распознавания откройте «Итог» на этом компьютере по адресу 127.0.0.1.')
  return fetch('/api/transcribe', {
    ...options, mode: 'same-origin', redirect: 'error', credentials: 'omit', cache: 'no-store',
  })
}

export async function audioAvailable(signal: AbortSignal): Promise<boolean> {
  try {
    signal.throwIfAborted()
    if (mac) return (await mac.postMessage({ action: 'info' })).audio && !signal.aborted
    const response = await request({ signal })
    return response.ok && (await response.json()).available === true
  } catch { return false }
}

// The response is newline-delimited JSON. Only a completed transcript may replace the draft.
export async function transcribe(file: File, signal: AbortSignal, onProgress: (progress: AudioProgress) => void): Promise<Transcript> {
  signal.throwIfAborted()
  if (!file.size) throw new Error('Запись пуста. Выберите другой файл.')
  if (!isRecording(file)) throw new Error('Этот формат записи не поддерживается. Попробуйте MP3, M4A или WAV.')
  if (file.size > AUDIO_LIMIT) throw new Error(errors.large)
  onProgress({ stage: 'upload', percent: 0 })
  if (mac) {
    try {
      return await transcribeOnMac(mac, file, signal, onProgress)
    } catch (reason) {
      signal.throwIfAborted()
      const code = errorCode(reason)
      throw new Error(Object.hasOwn(errors, code) ? errors[code] : errors.failed)
    }
  }
  const response = await request({
    signal, method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: file,
  }).catch(() => { throw new Error('Нет связи с локальным сервером «Итога». Проверьте, что он запущен.') })
  if (!response.ok || !response.body || !response.headers.get('Content-Type')?.startsWith('application/x-ndjson')) {
    const result = await response.json().catch(() => ({}))
    throw new Error(errors[result?.error] ?? errors.failed)
  }
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
  let buffer = ''
  try {
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      buffer += value
      let end
      while ((end = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, end)
        buffer = buffer.slice(end + 1)
        if (!line) continue
        const msg = JSON.parse(line)
        if (msg.error) throw new Error(errors[msg.error] ?? errors.failed)
        if (msg.stage === 'decode' || msg.stage === 'recognize') {
          onProgress({ stage: msg.stage, percent: msg.percent })
        } else if (typeof msg.text === 'string' && msg.text.trim() && msg.duration > 0) {
          return { text: msg.text, duration: msg.duration }
        }
      }
    }
  } catch (reason) {
    if (reason instanceof Error && !(reason instanceof TypeError || reason instanceof SyntaxError)) throw reason
  } finally { await reader.cancel().catch(() => {}) }
  throw new Error('Связь с локальным распознаванием прервалась. Попробуйте ещё раз.')
}
