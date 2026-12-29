import { useRef, useState, type ChangeEvent } from 'react'
import { ArrowRight, ArrowUpRight, AudioLines, CalendarDays, ChevronDown, CircleAlert, Clipboard, FileText, LoaderCircle, LockKeyhole, Paperclip, Plus, Trash2, X } from 'lucide-react'
import { AUDIO_ACCEPT, AUDIO_LIMIT, isRecording, MATERIAL_ACCEPT } from '../audio.ts'
import { mac } from '../mac.ts'
import { durationLabel, example, maxLength, removeSource, type Draft, type RecordingState } from './draft.ts'
import Home from './Home.tsx'
import RecordingStatus from './RecordingStatus.tsx'
import './intake.css'

interface IntakeProps {
  home: boolean
  onStart: () => void
  onExample: () => void
  helpOpen: boolean
  onHelp: () => void
  draft: Draft
  setDraft: (draft: Draft) => void
  onSubmit: () => void
  onReanalyze?: () => void
  onCancel: () => void
  onReset: () => void
  onResume: () => void
  current: boolean
  previous: string
  hasContent: boolean
  busy: boolean
  reading: boolean
  setReading: (reading: boolean) => void
  error: string
  upload: (file: File, index: number) => void
  recording: RecordingState | null
  canTranscribe: boolean | null
  dismissRecording: () => void
  confirm: (options: { heading: string; description: string; action: string; accept: () => void }) => void
}

const showDate = new Intl.DateTimeFormat('ru', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })
const count = new Intl.NumberFormat('ru-RU')
const max = count.format(maxLength)

export default function Intake(props: IntakeProps) {
  const { draft, setDraft, busy, onCancel, onSubmit, onReset, hasContent, error, current, previous, onResume, confirm } = props
  const { title, date, materials } = draft
  const { upload, recording, canTranscribe, dismissRecording } = props
  const recognizing = recording && 'progress' in recording
  const inputs = useRef<(HTMLTextAreaElement | null)[]>([])
  const { reading, setReading } = props
  const [notice, setNotice] = useState('')
  const [drag, setDrag] = useState(-1)
  const total = materials.reduce((sum, text) => sum + text.length, 0)
  const filled = materials.some(text => text.trim())
  const excess = total > maxLength
  const disabled = busy || reading
  const isExample = materials.length === 2 && materials.every((text, i) => text === example.materials[i])

  function update(patch: Partial<Draft>) {
    setNotice('')
    setDraft({ ...draft, ...patch })
  }

  function focus(index: number) {
    const previous = document.activeElement
    requestAnimationFrame(() => {
      // The user may already be typing a meeting title when the editor appears.
      if (document.activeElement === previous || document.activeElement === document.body) {
        inputs.current[index]?.focus()
      }
    })
  }

  function startText(text: string) {
    setNotice('')
    props.onStart()
    if (text) insert(text.replace(/\r\n?/gu, '\n'), 0)
    else focus(0)
  }

  function startFile(files: FileList) {
    props.onStart()
    if (files.length > 1) setNotice('Добавляйте по одному файлу в каждый источник.')
    else void readFile(files[0], 0)
  }

  function remove(index: number) {
    const accept = () => {
      update(removeSource(draft, index))
      focus(0)
    }
    if (materials[index].trim() || draft.recordings?.[index]) confirm({ heading: 'Убрать источник?', action: 'Убрать',
      description: draft.recordings?.[index] ? 'Запись и её расшифровка будут удалены из материалов встречи.' :
        'Текст этого источника удалится. Второй текст останется без изменений.', accept })
    else accept()
  }

  function insert(text: string, index: number) {
    const old = materials[index]
    update({ materials: materials.with(index, old.trim() ? old.trimEnd() + '\n' + text : text) })
    focus(index)
  }

  async function paste(index: number) {
    if (disabled) return
    setReading(true)
    try {
      const value = mac ? await mac.postMessage({ action: 'paste' }) : await navigator.clipboard.readText()
      if (value.trim()) insert(value, index)
      else setNotice('В буфере обмена нет текста.')
    } catch {
      setNotice(mac ? 'Нет доступа к буферу. Вставьте текст через ⌘V.' : 'Нет доступа к буферу. Вставьте текст через ⌘V или Ctrl+V.')
    } finally {
      setReading(false)
      focus(index)
    }
  }

  async function readFile(file: File | undefined, index: number) {
    if (disabled || !file) return
    setNotice('')
    if (isRecording(file)) {
      if (!file.size) return setNotice('Запись пуста. Выберите другой файл.')
      if (file.size > AUDIO_LIMIT) return setNotice('Выберите запись размером до 1 ГиБ.')
      return upload(file, index)
    }
    if (!/\.(?:txt|md)$/iu.test(file.name)) return setNotice('Выберите файл TXT, MD или запись в поддерживаемом формате, например MP3, M4A или WAV.')
    if (file.size > 4 * maxLength) return setNotice('Файл слишком большой. Загрузите до ' + max + ' знаков.')
    setReading(true)
    try {
      const text = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer())
      if (!text.trim() || text.includes('\0')) return setNotice('В файле нет читаемого текста. Выберите другой файл.')
      insert(text.replace(/\r\n?/gu, '\n'), index)
    } catch {
      setNotice('Не удалось прочитать файл. Сохраните его в UTF-8 или вставьте текст вручную.')
    } finally {
      setReading(false)
    }
  }

  function chooseFile(index: number, audio: boolean) {
    const picker = document.getElementById('import-' + index) as HTMLInputElement
    picker.accept = audio ? AUDIO_ACCEPT : MATERIAL_ACCEPT
    picker.click()
  }

  function recordingButton(index: number) {
    return <button type="button" className="text-btn upload-recording" disabled={disabled}
      title={canTranscribe === false ? 'Для распознавания нужен локальный модуль GigaAM' : 'Аудио или видео до 2 часов и 1 ГиБ'}
      onClick={() => chooseFile(index, true)}>
      <AudioLines size={17} /> Загрузить запись
    </button>
  }

  function changeDate(e: ChangeEvent<HTMLInputElement>) {
    if (!e.currentTarget.validity.badInput) update({ date: e.currentTarget.value })
  }

  const relative = !date && materials.some(text => /(?:^|[\s«"(])(?:сегодня|завтра|послезавтра|вчера)(?=[\s.,!?)»"]|$)/iu.test(text))
  const banner = excess ? 'Сократите текст на ' + count.format(total - maxLength) + ' зн. Лимит на встречу — ' + max + '.' : notice || error

  if (props.home) return <Home onText={startText} onFiles={startFile} onExample={props.onExample}
    disabled={disabled || props.helpOpen} />

  const status = recording && <RecordingStatus recording={recording} onCancel={onCancel} busy={disabled}
    onRetry={() => upload(recording.file, recording.index)} onClose={dismissRecording} />

  if (recognizing) return <main className="intake processing">
    <div className="intro">
      <span className="swatch" aria-hidden="true"/>
      <h1 tabIndex={-1}>Запись встречи</h1>
    </div>
    {status}
  </main>

  return (
    <main className={'intake' + (materials.length > 1 ? ' compare' : '')}>
      <div className="intro">
        <span className="swatch" aria-hidden="true"/>
        <h1 tabIndex={-1}>Материалы встречи</h1>
      </div>
      <form autoComplete="off" onSubmit={event => {
        event.preventDefault()
        if (filled && !excess && !disabled) onSubmit()
      }} onKeyDown={event => {
        if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
          event.preventDefault()
          event.currentTarget.requestSubmit()
        }
      }}>
        <div className="editor"
          onDragOver={event => { if (event.dataTransfer.types.includes('Files')) event.preventDefault() }}
          onDrop={event => {
            if (!event.dataTransfer.files.length || event.defaultPrevented) return
            event.preventDefault()
            if (event.dataTransfer.files.length > 1) setNotice('Добавляйте по одному файлу в каждый источник.')
            else void readFile(event.dataTransfer.files[0], 0)
          }}>
          <div className="fields">
            <label className="meeting-name">
              <FileText size={21} />
              <input type="text" aria-label="Название встречи" placeholder="Название встречи" disabled={disabled}
                spellCheck={false} maxLength={140} value={title} onChange={event => update({ title: event.target.value })} />
            </label>
            <div className="date-line">
              <label className={'date-button' + (date ? ' selected' : '')}>
                <CalendarDays size={17} />
                <span>{date ? showDate.format(new Date(date + 'T00:00:00Z')).replace(' г.', '') : 'Дата встречи'}</span>
                {!date && <ChevronDown size={15}/>}
                <input type="date" aria-label="Дата встречи" title="Дата встречи" disabled={disabled}
                  value={date} min="0001-01-01" max="9999-12-31" onChange={changeDate}
                  onClick={e => { try { e.currentTarget.showPicker?.() } catch { /* Native calendar */ } }} />
              </label>
              {date && <button className="icon-btn date-clear" aria-label="Убрать дату" title="Убрать дату"
                type="button" disabled={disabled} onClick={() => update({ date: '' })}><X size={15} /></button>}
            </div>
          </div>
          {status}
          <div className={'sources' + (materials.length > 1 ? ' double' : '')}>
            {materials.map((value, index) => {
              const demoLabel = index === 0 ? 'Заметки' : 'Расшифровка'
              const fileId = 'import-' + index
              const audio = draft.recordings?.[index]
              return <section className={'source-input' + (drag === index ? ' drag-in' : '')} key={index}
                onDragOver={event => {
                  if (event.dataTransfer.types.includes('Files')) { event.preventDefault(); setDrag(index) }
                }} onDragLeave={event => {
                  if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDrag(-1)
                }} onDrop={event => {
                  setDrag(-1)
                  if (!event.dataTransfer.files.length) return
                  event.preventDefault()
                  if (event.dataTransfer.files.length > 1) setNotice('Добавляйте по одному файлу в каждый источник.')
                  else void readFile(event.dataTransfer.files[0], index)
                }}>
                {(materials.length > 1 || audio) && <div className="source-label">
                  <label htmlFor={'material-' + index}>
                    {audio ? <><AudioLines size={17}/><span className="audio-file-name" title={audio.file.name}>{audio.file.name}</span> · {durationLabel(audio.duration)}</>
                      : isExample ? demoLabel : 'Источник ' + (index + 1)}
                  </label>
                  <button type="button" className="icon-btn" title="Убрать источник" aria-label="Убрать источник"
                    disabled={disabled} onClick={() => remove(index)}><X size={16}/></button>
                </div>}
                {audio && <p className="transcript-note">Спикеры не определяются. Можно добавить имена перед репликами.</p>}
                <div className="writing-area">
                  <textarea id={'material-' + index} ref={node => { inputs.current[index] = node }}
                    aria-label={'Материал ' + (index + 1)} placeholder={index ? 'Вставьте второй текст для сравнения…' : 'Вставьте заметки, переписку или расшифровку встречи…'}
                    spellCheck={false} value={value} disabled={disabled} onChange={event => update({ materials: materials.with(index, event.target.value) })} />
                  {!value && <button type="button" className="paste-button text-btn" onClick={() => void paste(index)}
                    disabled={disabled}><Clipboard size={16}/>Вставить из буфера</button>}
                </div>
                <div className="editor-tools">
                  <input id={fileId} hidden type="file" accept={MATERIAL_ACCEPT} disabled={disabled}
                    onChange={event => {
                      void readFile(event.target.files?.[0], index)
                      event.target.value = ''
                    }} />
                  {recordingButton(index)}
                  <button type="button" title="Файл TXT, MD или запись" className="text-btn" disabled={disabled}
                    onClick={() => chooseFile(index, false)}>
                    <Paperclip size={17}/> {value ? 'Добавить файл' : 'Загрузить файл'}
                  </button>
                  {materials.length === 1 && <>
                    <span className="tool-divider"/>
                    <button className="text-btn" type="button" disabled={disabled} onClick={() => {
                      update({ materials: [value, ''] })
                      focus(1)
                    }}><Plus size={18} />Добавить источник</button>
                  </>}
                  <span className={'meter' + (excess ? ' over' : '')}>{count.format(value.length)}{materials.length === 1 && ' / ' + max}</span>
                </div>
              </section>
            })}
          </div>
        </div>
        {banner ? <div role="alert" className="banner"><CircleAlert size={18}/><span>{banner}</span>
          {notice && !excess && <button type="button" className="icon-btn" aria-label="Закрыть" onClick={() => setNotice('')}><X size={16}/></button>}
        </div> : relative && <div className="relative-hint"><CalendarDays size={16}/>Без даты встречи «сегодня» и «завтра» останутся как в исходнике.</div>}
        {previous && <div className="resume">
          <span>Предыдущая версия · {previous}</span>
          <button type="button" className="text-btn" disabled={disabled} onClick={onResume}>Открыть прежний итог</button>
        </div>}
        <div className="intake-actions">
          {hasContent ? <button type="button" className="text-btn clear-button" disabled={disabled} onClick={onReset}>
            <Trash2 size={17}/>Очистить
          </button> : <button type="button" className="text-btn example-btn" disabled={disabled} onClick={props.onExample}>
            Открыть пример<ArrowUpRight size={15}/>
          </button>}
          {props.onReanalyze && !busy && <button className="text-btn" type="button" onClick={props.onReanalyze}
            disabled={disabled || excess}>Обновить разбор</button>}
          {busy ? <button type="button" className="quiet-btn" onClick={onCancel}><LoaderCircle className="rotate" size={18}/>Отменить разбор</button>
            : <button className="primary-btn submit-btn" type="submit" disabled={!filled || excess || reading}>
              {error ? 'Повторить' : current ? 'Вернуться к итогу' : 'Собрать итог'}<ArrowRight size={19}/>
            </button>}
        </div>
      </form>
      <button type="button" className="text-btn privacy" onClick={props.onHelp} aria-label="Как это работает"
        title="Как это работает"><LockKeyhole size={14}/>Материалы остаются на устройстве</button>
    </main>
  )
}
