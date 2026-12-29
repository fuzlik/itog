import type { MeetingInput, ReviewItem } from './engine/types.ts'

export function runWorker(input: MeetingInput, signal: AbortSignal, allowEmpty = false) {
  return new Promise<ReviewItem[]>((resolve, reject) => {
    const worker = new Worker(new URL('./analysis.worker.ts', import.meta.url), { type: 'module' })
    const timer = setTimeout(() => fail('Разбор занял слишком много времени. Попробуйте сократить текст.'), 20_000)
    function dispose() {
      signal.removeEventListener('abort', abort)
      worker.terminate()
      clearTimeout(timer)
    }
    function fail(message: string) { dispose(); reject(new Error(message)) }
    function abort() { fail('Разбор отменён.') }
    signal.addEventListener('abort', abort, { once: true })
    worker.onmessage = ({ data }) => {
      if (data.error) return fail(data.error)
      dispose()
      resolve(data.items)
    }
    worker.onerror = () => fail('Не удалось запустить разбор. Попробуйте ещё раз.')
    worker.postMessage({ input, allowEmpty })
  })
}
