import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ArrowUpLeft, Check, History, LockKeyhole, Moon, Sun } from 'lucide-react'
import Review, { type ExportState } from './review/Review.tsx'
import Prism from './input/Prism.tsx'
import Intake from './input/Intake.tsx'
import { Modal } from './Modal.tsx'
import {
  analyzeDraft, emptyDraft, example, hasContent, labelsFor, namesFor, recordingSlot, recordingsFor, unchanged, withTranscript,
  type Draft, type Recording, type RecordingJob, type RecordingState,
} from './input/draft.ts'
import { runAnalysis, suggest } from './analysis.ts'
import { audioAvailable, transcribe } from './audio.ts'
import { errorCode, mac } from './mac.ts'
import { attachOnMac } from './macAudio.ts'
import { useMacMenu } from './useMacMenu.ts'
import { moveHistory } from './motion.ts'
import type { Session } from './history/protocol.ts'
import { useHistory } from './history/useHistory.ts'
import HistoryPanel from './history/HistoryPanel.tsx'
import type { Row } from './review/message.ts'
import { prepareRebuild, type Rebuild } from './review/rebuild.ts'
import RebuildDialog from './review/RebuildDialog.tsx'
import './history/status.css'

type Screen = 'home' | 'input' | 'review'
const rebuildHint = 'Сохраним ваши правки. Если изменился сам пункт, предложим сравнить оба варианта.'
const device = mac || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints < 2) ? 'На этом Mac' : 'На устройстве'

type Confirmation = {
  heading: string
  description: string
  action: string
  accept: () => void
}

function scrollTop() {
  window.scrollTo({ top: 0, behavior: 'instant' })
  requestAnimationFrame(() => document.querySelector<HTMLElement>('#root main:not([hidden] *) h1')?.focus({ preventScroll: true }))
}

export default function App() {
  const [theme, setTheme] = useState<'dark' | 'light'>(() => document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light')
  const [screen, setScreen] = useState<Screen>('home')
  const reviewing = screen === 'review'
  const [help, setHelp] = useState(false)
  const [confirm, setConfirm] = useState<Confirmation | null>(null)
  const [draft, setDraft] = useState<Draft>(emptyDraft)
  const [session, setSession] = useState<Session | null>(null)
  const [comparison, setComparison] = useState<{ next: Session; plan: Rebuild } | null>(null)
  const currentId = session?.id, revision = session?.revision
  const setRows = useCallback((edit: (rows: Row[]) => Row[]) => {
    setSession(previous => previous && previous.id === currentId && previous.revision === revision
      ? { ...previous, rows: edit(previous.rows) } : previous)
  }, [currentId, revision])
  const history = useHistory(session)
  const [leaving, setLeaving] = useState(false)
  const { autosaving, saveFailed } = history
  const [switching, setSwitching] = useState(false)
  const [attaching, setAttaching] = useState(false)
  const [ai, setAi] = useState(false)
  const [canTranscribe, setCanTranscribe] = useState<boolean | null>(null)
  const [recording, setRecording] = useState<RecordingState | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [reading, setReading] = useState(false)
  const [exportState, setExportState] = useState<ExportState>('disabled')
  const controller = useRef<AbortController | null>(null)
  const input = analyzeDraft(draft)
  const current = session !== null && unchanged(session.input, input)
  const dirty = hasContent(draft) || !!session || !!recording || !!draft.recordings?.some(Boolean)
  const unsavedInput = session
    ? !current || draft.title.trim() !== session.title || !!recording
    : dirty
  const working = busy || reading || switching || attaching || (reviewing && exportState === 'saving')
  const idle = !working && !confirm && !help && !comparison
  const canOpen = idle && screen === 'home'
  const canSave = idle && reviewing && exportState === 'ready'

  useMacMenu({
    new: idle && !autosaving ? reset : undefined,
    history: !comparison && !confirm && !help && !attaching ? () => showHistory(true) : undefined,
    help: !comparison && !confirm && !attaching ? () => setHelp(true) : undefined,
    theme: toggleTheme,
  })

  useLayoutEffect(() => {
    void mac?.postMessage({
      action: 'state', dirty: unsavedInput || saveFailed, busy: working, canOpen, canSave, autosaving, saveFailed,
    }).catch(() => {})
  }, [unsavedInput, working, canOpen, canSave, autosaving, saveFailed])

  const retained = useRef<string[]>([])
  useLayoutEffect(() => {
    if (!mac) return
    // Keep staging data for a failed save and for a transcript awaiting analysis.
    const sources = [...(draft.recordings ?? []), ...(session?.recordings ?? [])]
    const keep = [...new Set(sources.flatMap(source => source?.audioId ? [source.audioId] : []))]
    if (retained.current.some(id => !keep.includes(id))) {
      void mac.postMessage({ action: 'discardAudio', keep }).catch(() => {})
    }
    retained.current = keep
  }, [draft.recordings, session?.recordings])

  useLayoutEffect(() => {
    document.documentElement.dataset.theme = theme
    document.documentElement.style.colorScheme = theme
    document.querySelector('meta[name=theme-color]')?.setAttribute('content', theme === 'dark' ? '#101013' : '#f8f8fa')
  }, [theme])
  useEffect(() => {
    const abort = new AbortController()
    if (mac) {
      mac.postMessage({ action: 'info' }).then(info => {
        if (abort.signal.aborted) return
        setCanTranscribe(info.audio)
        setAi(info.ai)
      }).catch(() => {
        if (!abort.signal.aborted) setCanTranscribe(false)
      })
    } else {
      audioAvailable(abort.signal).then(ready => {
        if (!abort.signal.aborted) setCanTranscribe(ready)
      })
      if (['localhost', '127.0.0.1'].includes(location.hostname)) {
        fetch('/api/shorten', { signal: abort.signal }).then(r => r.json()).then(data => setAi(data.available === true)).catch(() => {})
      }
    }
    return () => { abort.abort(); controller.current?.abort() }
  }, [])
  useEffect(() => {
    const titles = { home: 'Новая встреча', input: 'Материалы встречи', review: 'Протокол встречи' }
    document.title = titles[screen] + ' — Итог'
  }, [screen])

  function toggleTheme() {
    const next = theme === 'light' ? 'dark' : 'light'
    setTheme(next)
    if (mac) return void mac.postMessage({ action: 'theme', theme: next }).catch(() => {})
    try { localStorage.setItem('itog-theme', next) } catch { /* Private tab */ }
  }

  function showHistory(open: boolean) {
    if (open === history.visible) return
    moveHistory(open, history.show, setLeaving)
    if (!open) requestAnimationFrame(() => document.querySelector<HTMLElement>('.show-history')?.focus())
  }

  function change(next: Draft) {
    setDraft(next)
    setError('')
    if (next === emptyDraft) setRecording(null)
  }

  function cancel() {
    controller.current?.abort()
    controller.current = null
    if (recording && 'progress' in recording) {
      setRecording(recording.progress.stage === 'analyze' ? null :
        { file: recording.file, index: recording.index, cancelled: true })
    }
    setBusy(false)
  }

  function closeCompactPanel() {
    if (history.visible && window.matchMedia('(max-width: 999px)').matches) history.show(false)
  }

  function returnHome() {
    closeCompactPanel()
    cancel()
    setSession(null)
    setExportState('disabled')
    change(emptyDraft)
    setScreen('home')
    scrollTop()
  }

  function leave(accept: () => void, opening = false) {
    if (working || autosaving) return
    document.querySelectorAll('audio').forEach(player => player.pause())
    if (mac ? !unsavedInput && !saveFailed : !dirty) return accept()
    closeCompactPanel()
    setConfirm({ heading: opening ? 'Открыть другую встречу?' : 'Начать новую встречу?',
      action: opening ? 'Открыть' : 'Начать заново',
      description: !mac ? 'Материалы встречи, записи, итог и ваши правки будут удалены из этой вкладки.'
        : saveFailed ? 'Не удалось сохранить встречу. Если продолжить, последние правки будут потеряны.'
        : 'Несохранённые материалы будут потеряны. Готовые протоколы останутся в истории на Mac.',
      accept,
    })
  }

  function reset() { leave(returnHome) }

  async function loadMeeting(id: string) {
    setSwitching(true)
    try {
      await history.open(id, next => {
        setRecording(null)
        change({ title: next.title, date: next.input.date ?? '', materials: next.input.materials,
          recordings: next.recordings, recordingNames: next.recordingNames })
        setSession(next)
        setScreen('review')
        closeCompactPanel()
        scrollTop()
      })
    } catch {
      setConfirm({ heading: 'Не удалось открыть встречу', action: 'Повторить',
        description: 'Проверьте доступ к истории на Mac. Текущая встреча осталась без изменений.',
        accept: () => void loadMeeting(id) })
    } finally { setSwitching(false) }
  }

  function openMeeting(id: string) {
    if (session?.id === id) {
      closeCompactPanel()
      setScreen('review')
      scrollTop()
    } else leave(() => void loadMeeting(id), true)
  }

  function deleteMeeting(id: string) {
    const active = session?.id === id
    const title = history.entries.find(entry => entry.id === id)?.title
    async function remove() {
      setSwitching(true)
      try {
        await history.remove(id)
        if (active) returnHome()
      } catch {
        setConfirm({ heading: 'Не удалось удалить встречу', action: 'Повторить',
          description: 'Запись осталась в истории. Повторите попытку.', accept: remove })
      } finally { setSwitching(false) }
    }
    setConfirm({ heading: 'Удалить встречу из истории?', action: 'Удалить',
      description: 'Протокол «' + title + '», его материалы, звук и правки будут удалены из истории. ' +
        'Исходные файлы и экспортированные копии останутся. Отменить удаление нельзя.',
      accept: remove })
  }

  async function processInput(job?: RecordingJob, initial = draft, force = false) {
    const request = new AbortController()
    controller.current?.abort()
    controller.current = request
    setError('')
    setBusy(true)
    let recognizing = !!job
    try {
      let next = initial
      if (job) {
        const result = await transcribe(job.file, request.signal, progress => {
          if (!request.signal.aborted) setRecording({ ...job, progress })
        })
        if (request.signal.aborted) return
        recognizing = false
        setRecording({ ...job, progress: { stage: 'analyze', percent: 0 } })
        setCanTranscribe(true)
        next = withTranscript(initial, job, result)
        // Keep a complete, editable transcript even if the second step fails.
        setDraft(next)
      }
      const input = analyzeDraft(next)
      const update = { input, title: next.title.trim(), recordings: recordingsFor(next), recordingNames: namesFor(next) }
      if (!force && session && unchanged(input, session.input)) {
        if (update.title !== session.title || job || update.recordings.some((r, i) => r !== session.recordings[i])) {
          setSession({ ...session, ...update })
        }
      } else {
        const items = await runAnalysis(input, request.signal, update.recordings.some(Boolean))
        if (request.signal.aborted) return
        const plan = prepareRebuild(session?.rows ?? [], items)
        const nextSession = {
          ...update, id: session?.id ?? (mac ? crypto.randomUUID() : 'web'),
          revision: (session?.revision || 0) + 1, rows: plan.rows,
        }
        if (plan.choices.length) {
          setComparison({ next: nextSession, plan })
          return
        }
        setSession(nextSession)
      }
      if (request.signal.aborted) return
      setScreen('review')
      scrollTop()
    } catch (reason) {
      if (request.signal.aborted) return
      setScreen('input')
      const message = reason instanceof Error ? reason.message : 'Не удалось разобрать встречу.'
      if (job && recognizing) setRecording({ ...job, error: message })
      else setError(message)
    } finally {
      if (controller.current === request) {
        if (job && !recognizing) setRecording(null)
        setBusy(false)
        controller.current = null
      }
    }
  }

  async function attach(index: number, file: File) {
    if (!mac || !session || !idle || autosaving || !session.input.materials[index]) return
    if (!current) {
      setConfirm({ heading: 'Материалы изменились', action: 'К материалам',
        description: 'Сначала пересоберите протокол, чтобы привязать запись к нужной расшифровке.',
        accept: () => setScreen('input') })
      return
    }
    const request = new AbortController()
    controller.current = request
    setAttaching(true)
    try {
      const audio = await attachOnMac(mac, file, request.signal)
      if (request.signal.aborted) return
      const source: Recording = { file, ...audio }
      const recordings = [...session.recordings]
      recordings[index] = source
      const names = [...session.recordingNames]
      names[index] = file.name
      const slots = draft.materials.flatMap((text, i) => text.trim() ? [i] : [])
      const draftRecordings = [...(draft.recordings ?? [])]
      draftRecordings[slots[index]] = source
      setDraft({ ...draft, recordings: draftRecordings })
      setSession(previous => previous?.id === session.id
        ? { ...previous, recordings, recordingNames: names } : previous)
    } catch (reason) {
      if (!request.signal.aborted) setConfirm({
        heading: 'Не удалось прикрепить запись', action: 'Повторить',
        description: errorCode(reason) === 'long' ? 'Выберите запись до двух часов.'
          : 'Проверьте звуковую дорожку и свободное место на Mac. Протокол и правки остались без изменений.',
        accept: () => void attach(index, file),
      })
    } finally {
      if (controller.current === request) controller.current = null
      setAttaching(false)
    }
  }

  function upload(file: File, preferred: number) {
    if (busy) return
    const index = recordingSlot(draft, preferred)
    const replace = !!draft.materials[index]?.trim()
    const accept = () => processInput({ file, index })
    if (!session && !replace) return void accept()
    const action = replace
      ? 'После распознавания расшифровка заменит текст источника ' + (index + 1) + '.'
      : 'Добавим расшифровку к материалам встречи.'
    setConfirm({ heading: replace ? 'Заменить источник записью?' : 'Добавить запись?',
      description: action + (session ? ' ' + rebuildHint : ''),
      action: 'Распознать запись', accept })
  }

  function submit() {
    if (busy) return
    if (session && !current && !error) {
      setConfirm({ heading: 'Собрать итог заново?', action: 'Пересобрать',
        description: 'Материалы или дата изменились. ' + rebuildHint,
        accept: processInput })
    } else void processInput()
  }

  const shell = <div className="app-shell" data-page={screen} inert={switching}>
    {screen === 'home' && <Prism />}
    <header className="app-bar">
      <div className="wordmark"><span aria-hidden="true" />итог</div>
      {mac && !history.visible && <button className="text-btn show-history" type="button"
        aria-label="История встреч" title="История встреч (⌘Y)" aria-controls="history-panel"
        onClick={() => showHistory(true)}>
        <History size={17} /><span>История</span>
      </button>}
      <div className="bar-actions">
        {mac && reviewing && !saveFailed && <span className="saved-state" role="status">
          {!autosaving && <Check size={14} />}{autosaving ? 'Сохранение…' : 'Сохранено на Mac'}
        </span>}
        {screen === 'home'
          ? <button type="button" className="text-btn help-btn" onClick={() => setHelp(true)}
              title="Как это работает" aria-label="Как это работает">
              <LockKeyhole size={14}/>{device}
            </button>
          : !history.visible && <button type="button" className="text-btn new-meeting" onClick={reset} disabled={working || autosaving}>
              <ArrowUpLeft size={17}/>{dirty ? 'Новая встреча' : 'На главную'}
            </button>}
        <button type="button" className="icon-btn theme-btn" aria-label={theme === 'light' ? 'Тёмная тема' : 'Светлая тема'}
          onClick={toggleTheme}>
          {theme === 'light' ? <Moon size={17}/> : <Sun size={17}/>}
        </button>
      </div>
    </header>
    {saveFailed && <div className="save-failure" role="alert">
      <span>Не удалось сохранить встречу. Проверьте свободное место и доступ к папке приложения.</span>
      <button type="button" className="text-btn" onClick={history.retry}>Повторить</button>
    </div>}

    {!reviewing && <Intake
      home={screen === 'home'} onStart={() => setScreen('input')}
      onExample={() => { change(example); void processInput(undefined, example) }}
      helpOpen={help || switching || !!confirm || !!comparison} onHelp={() => setHelp(true)}
      draft={draft} setDraft={change} busy={busy} reading={reading} setReading={setReading} onSubmit={submit} onCancel={cancel}
      upload={upload} recording={recording} canTranscribe={canTranscribe} dismissRecording={() => setRecording(null)}
      error={error} onReset={reset} confirm={setConfirm}
      hasContent={dirty} current={current}
      onReanalyze={current && session.revision === 0 ? () => setConfirm({
        heading: 'Обновить разбор?', action: 'Пересобрать',
        description: 'Заново проверим сохранённый текст без повторного распознавания записи. ' + rebuildHint,
        accept: () => void processInput(undefined, draft, true),
      }) : undefined}
      previous={session && !current ? labelsFor(session.input.materials).join(' + ') : ''}
      onResume={() => { setScreen('review'); scrollTop() }}
    />}
    {session && <div hidden={!reviewing}>
      <Review key={session.id + ':' + session.revision} rows={session.rows} title={session.title} date={session.input.date ?? ''}
        setRows={setRows}
        recordingNames={session.recordingNames}
        onAttach={mac && idle && !autosaving ? attach : undefined}
        materials={session.input.materials}
        recordings={session.recordings} suggest={ai ? suggest : undefined}
        onExportState={mac ? setExportState : undefined} enableSaveMenu={canSave}
        onBack={() => { setScreen('input'); scrollTop() }} />
    </div>}

    {attaching && <Modal heading="Готовим запись для истории" onClose={() => controller.current?.abort()}>
      <p>Сохраняем звуковую дорожку. Текст протокола и правки останутся без изменений.</p>
      <div className="modal-actions"><button type="button" className="quiet-btn"
        onClick={() => controller.current?.abort()}>Отмена</button></div>
    </Modal>}
    {comparison && <RebuildDialog plan={comparison.plan} onClose={() => setComparison(null)}
      onApply={rows => {
        setSession({ ...comparison.next, rows })
        setComparison(null)
        setScreen('review')
        scrollTop()
      }} />}
    {confirm && <Modal heading={confirm.heading} onClose={() => setConfirm(null)}>
      <p>{confirm.description}</p>
      <div className="modal-actions">
        <button type="button" className="quiet-btn" onClick={() => setConfirm(null)}>Отмена</button>
        <button type="button" className="primary-btn" onClick={() => { setConfirm(null); confirm.accept() }}>{confirm.action}</button>
      </div>
    </Modal>}
    {help && <Modal heading="Как это работает" onClose={() => setHelp(false)}>
      <ol className="help-steps">
        <li><b>Загрузите запись или вставьте текст</b>Перетащите аудио или видео до 2 часов и 1 ГиБ. GigaAM распознает русскую речь на этом устройстве. Имена говорящих можно добавить вручную в материалах встречи.</li>
        <li><b>Добавьте заметки, если они есть</b>Вставьте текст или откройте TXT либо MD. Начинайте реплики с новой строки. Укажите дату встречи, чтобы заменить «завтра» на дату.</li>
        <li><b>Сверьте протокол</b>Откройте «Нужно проверить», чтобы сверить спорные пункты с цитатами. Выберите вариант или исправьте текст. Если измените материалы, сможете сравнить свои правки с новым разбором.</li>
        <li><b>Сохраните результат</b>Откройте «Для чата» и скопируйте сообщение со ссылками. {mac
          ? 'Нажмите ⌘S, чтобы сохранить протокол в TXT на Mac.'
          : 'Для записи можно скачать протокол в TXT.'}</li>
      </ol>
      <div className="help-data">
        <b><LockKeyhole size={15}/> Данные встречи</b>
        {mac ? 'Протокол, материалы, правки и звук записи сохраняются в истории на этом Mac. Откройте историю через ⌘Y. Чтобы послушать фрагмент, нажмите время в расшифровке или цитате. Из видео сохраняется только звук. До первого разбора черновик остаётся в окне.'
          : 'Материалы и правки хранятся во вкладке до сброса или перезагрузки.'} Скопированное сообщение остаётся в буфере обмена.
        {ai && ' По кнопке «Сократить с ИИ» выбранная фраза передаётся локальной модели на этом компьютере.'}
      </div>
    </Modal>}
  </div>
  if (!mac) return shell
  return <div className="mac-workspace" data-history={history.visible ? 'open' : 'closed'}>
    {(history.visible || leaving) && <HistoryPanel leaving={leaving} entries={history.entries} activeId={session?.id}
      loading={history.loading} error={history.error} disabled={!idle || autosaving}
      onRetry={history.refresh} onOpen={openMeeting} onDelete={deleteMeeting}
      onClose={() => showHistory(false)} onNew={reset} />}
    {shell}
  </div>
}
