import type { AudioProgress, Transcript } from './audio.ts'
import type { MacBridge } from './mac.ts'

// readAsDataURL encodes natively. One 384 KiB slice becomes at most 512 KiB of base64.
const chunkSize = 384 * 1024

function encode(blob: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject('storage')
    reader.onload = () => {
      const result = reader.result as string
      resolve(result.slice(result.indexOf(',') + 1))
    }
    reader.readAsDataURL(blob)
  })
}

export async function transcribeOnMac(bridge: MacBridge, file: File, signal: AbortSignal,
  onProgress: (progress: AudioProgress) => void): Promise<Transcript> {
  return transfer(bridge, file, signal, onProgress, async id => {
    const result = await bridge.postMessage({ action: 'transcribe', id })
    if (!result?.text?.trim() || !Number.isFinite(result.duration) || result.duration <= 0) throw new Error('failed')
    return result
  })
}

export function attachOnMac(bridge: MacBridge, file: File, signal: AbortSignal) {
  return transfer(bridge, file, signal, () => {}, async id => {
    const result = await bridge.postMessage({ action: 'attach', id })
    if (!result?.audioId || !Number.isFinite(result.duration) || result.duration <= 0) throw new Error('invalid')
    return result
  })
}

async function transfer<T>(bridge: MacBridge, file: File, signal: AbortSignal,
  onProgress: (progress: AudioProgress) => void, finish: (id: string) => Promise<T>): Promise<T> {
  signal.throwIfAborted()
  const id = crypto.randomUUID()
  const events = new AbortController()
  const options = { signal: events.signal }
  const interrupted = new Promise<never>((_, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), options)
  })
  let started = false

  async function send() {
    await bridge.postMessage({ action: 'begin', id, size: file.size })
    started = true
    let percent = 0
    for (let start = 0; start < file.size; start += chunkSize) {
      signal.throwIfAborted()
      const end = Math.min(file.size, start + chunkSize)
      const data = await encode(file.slice(start, end))
      signal.throwIfAborted()
      await bridge.postMessage({ action: 'chunk', id, data })
      signal.throwIfAborted()
      const next = Math.floor(end * 100 / file.size)
      if (next !== percent) onProgress({ stage: 'upload', percent: next })
      percent = next
    }

    signal.throwIfAborted()
    onProgress({ stage: 'decode', percent: 0 })
    signal.throwIfAborted()
    window.addEventListener('itog-progress', event => {
      const details = (event as CustomEvent<AudioProgress & { id: string }>).detail
      if (signal.aborted || details?.id !== id) return
      const { stage, percent } = details
      if ((stage === 'decode' || stage === 'recognize' || stage === 'archive') && Number.isFinite(percent)) {
        onProgress({ stage, percent: Math.min(100, Math.max(0, percent)) })
      }
    }, options)
    const result = await finish(id)
    signal.throwIfAborted()
    return result
  }

  try {
    // Don't wait for recognition to finish if the user cancels before the native reply.
    return await Promise.race([send(), interrupted])
  } catch (reason) {
    if (started || signal.aborted) void bridge.postMessage({ action: 'cancel', id }).catch(() => {})
    signal.throwIfAborted()
    throw reason
  } finally {
    events.abort()
  }
}
