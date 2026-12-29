import { useLayoutEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent } from 'react'
import { FileText, History, LoaderCircle, LockKeyhole, PanelLeftClose, Plus, RotateCcw, Search, Trash2, X } from 'lucide-react'
import type { HistorySummary } from '../mac.ts'
import './panel.css'

interface HistoryPanelProps {
  leaving: boolean
  entries: HistorySummary[]
  activeId?: string
  loading: boolean
  error: string
  disabled: boolean
  onRetry: () => void
  onOpen: (id: string) => void
  onDelete: (id: string) => void
  onClose: () => void
  onNew: () => void
}

const clock = new Intl.DateTimeFormat('ru', { hour: '2-digit', minute: '2-digit' })
const day = new Intl.DateTimeFormat('ru', { day: 'numeric', month: 'long' })
const fullDate = new Intl.DateTimeFormat('ru', { day: 'numeric', month: 'long', year: 'numeric' })

function groupDay(time: number, today: Date, yesterday: Date) {
  const date = new Date(time)
  if (date.toDateString() === today.toDateString()) return 'Сегодня'
  if (date.toDateString() === yesterday.toDateString()) return 'Вчера'
  return (date.getFullYear() === today.getFullYear() ? day : fullDate).format(date)
}

function clean(value: string) {
  return value.trim().replace(/\s+/gu, ' ')
}

function fold(value: string) {
  return value.toLowerCase().replaceAll('ё', 'е')
}

// Keep a match in view even if it is near the end of a long preview.
function highlight(value: string, search: string) {
  if (!search) return value
  const at = fold(value).indexOf(search)
  if (at < 0) return value
  const start = at > 12 ? Math.min(at, value.indexOf(' ', at - 12) + 1 || at) : 0
  const before = (start ? '…' : '') + value.slice(start, at)
  return <>{before}<mark>{value.slice(at, at + search.length)}</mark>{value.slice(at + search.length)}</>
}

const narrowWindow = '(width < 1000px)'

function blockFile(event: DragEvent) {
  if (!event.dataTransfer.types.includes('Files') && !event.dataTransfer.files.length) return
  event.preventDefault()
  event.stopPropagation()
  event.dataTransfer.dropEffect = 'none'
}

const blockImport = { onDragEnter: blockFile, onDragOver: blockFile, onDrop: blockFile }

export default function HistoryPanel({ leaving, entries, activeId, loading, error, disabled,
  onRetry, onOpen, onDelete, onClose, onNew }: HistoryPanelProps) {
  const [overlay, setOverlay] = useState(() => matchMedia(narrowWindow).matches)
  const [query, setQuery] = useState('')
  const drawer = useRef<HTMLDialogElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const results = useRef<HTMLDivElement>(null)
  const deleteButton = useRef<HTMLButtonElement | null>(null)
  const needle = fold(clean(query))
  const visible = useMemo(() => entries
    .map(entry => ({ ...entry, title: clean(entry.title) || 'Встреча без названия', preview: clean(entry.preview) }))
    .filter(({ title, preview }) => !needle || fold(title).includes(needle) || fold(preview).includes(needle))
    .sort((a, b) => b.updatedAt - a.updatedAt || b.createdAt - a.createdAt), [entries, needle])
  const today = new Date()
  const yesterday = new Date(today)
  yesterday.setDate(today.getDate() - 1)

  useLayoutEffect(() => {
    const media = matchMedia(narrowWindow)
    const update = () => setOverlay(media.matches)
    media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [])

  useLayoutEffect(() => {
    const dialog = drawer.current
    if (!dialog || leaving) return
    dialog.showModal()
    search.current?.focus()
    return () => dialog.close()
  }, [overlay, leaving])

  useLayoutEffect(() => { results.current?.scrollTo(0, 0) }, [needle])

  useLayoutEffect(() => {
    if (disabled || !deleteButton.current) return
    const button = deleteButton.current
    deleteButton.current = null
    requestAnimationFrame(() => {
      if (document.activeElement === document.body) {
        const next = button.isConnected ? button : search.current
        next?.focus()
      }
    })
  }, [disabled])

  function clearSearch() {
    setQuery('')
    search.current?.focus()
  }

  function navigate(event: KeyboardEvent<HTMLDivElement>) {
    if (event.nativeEvent.isComposing || event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return
    const { key, target } = event
    if (key === 'Escape') {
      event.preventDefault()
      if (query) clearSearch()
      else onClose()
      return
    }
    const inSearch = target === search.current
    if (inSearch && key === 'Enter' && !disabled && visible.length) {
      event.preventDefault()
      onOpen(visible[0].id)
      return
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(key) || !(target instanceof HTMLElement)) return
    const row = target.closest('li')
    if (!row && !(inSearch && key.startsWith('Arrow'))) return
    const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('.history-open:enabled'))
    if (!buttons.length) return
    event.preventDefault()
    const index = buttons.findIndex(button => row?.contains(button))
    if (key === 'Home') buttons[0].focus()
    if (key === 'End') buttons.at(-1)?.focus()
    if (key === 'ArrowDown') buttons[index + 1]?.focus()
    if (key === 'ArrowUp') {
      if (index === 0) search.current?.focus()
      else buttons.at(inSearch ? -1 : index - 1)?.focus()
    }
  }

  const panel = <div className="history-content" onKeyDown={navigate} onPaste={event => event.stopPropagation()}>
    <header>
      <h2 id="history-title">История встреч</h2>
      <button type="button" className="icon-btn" onClick={onClose} aria-label="Скрыть панель" title="Скрыть панель">
        <PanelLeftClose size={18} />
      </button>
    </header>
    <button type="button" className="history-new" onClick={onNew} disabled={disabled}>
      <Plus size={18} />Новая встреча<kbd aria-hidden="true">⌘N</kbd>
    </button>
    <div className="history-search">
      <Search size={16} />
      <input ref={search} type="search" value={query} onChange={event => setQuery(event.target.value)}
        placeholder="Поиск по встречам" aria-label="Поиск по встречам" autoComplete="off" spellCheck={false} />
      {query && <button className="icon-btn" type="button" aria-label="Очистить поиск" onClick={clearSearch}>
        <X size={15} />
      </button>}
    </div>

    <div className="history-results" ref={results}>
      {loading && <p className="history-loading" role="status"><LoaderCircle className="rotate" size={15} />Загрузка встреч…</p>}
      {error && <div className="history-error">
        <p role="alert">{error}</p>
        <button type="button" className="text-btn" onClick={onRetry} disabled={disabled || loading}>
          <RotateCcw size={14} />Повторить
        </button>
      </div>}
      {!error && !loading && !visible.length && <div className="history-empty" role="status">
        {needle ? <Search size={23} /> : <History size={23} />}
        <p>{needle ? 'Ничего не найдено' : 'Здесь появятся ваши встречи'}</p>
        {needle && <span>Попробуйте другое слово</span>}
      </div>}

      {!!visible.length && <ul aria-label="Список встреч" role="list">
        {visible.map(({ id, title, preview, updatedAt, date }, index) => {
          const label = groupDay(updatedAt, today, yesterday)
          const first = !index || label !== groupDay(visible[index - 1].updatedAt, today, yesterday)
          const time = clock.format(updatedAt)
          const meetingDate = Date.parse(date + 'T12:00:00')
          const details = Number.isFinite(meetingDate) ? fullDate.format(meetingDate) : ''
          const description = [details, preview].filter(Boolean).join(' · ')
          return <li key={id}>
            {first && <h3>{label}</h3>}
            <div className="history-row">
              <button type="button" className="history-open" disabled={disabled} onClick={() => onOpen(id)}
                aria-current={id === activeId || undefined} aria-label={'Открыть встречу „' + title + '“'}
                aria-description={description} title={[title, description, 'Изменено ' + fullDate.format(updatedAt) + ' в ' + time].filter(Boolean).join('\n')}>
                <FileText size={16} />
                <span className="history-name">{highlight(title, needle)}</span>
                <time dateTime={new Date(updatedAt).toISOString()}>{time}</time>
                {(preview || details) && <span className="history-preview">{highlight(preview || details, needle)}</span>}
              </button>
              <button type="button" className="history-delete icon-btn" disabled={disabled}
                onClick={event => { deleteButton.current = event.currentTarget; onDelete(id) }}
                aria-label={'Удалить встречу „' + title + '“'} title="Удалить встречу">
                <Trash2 size={15} />
              </button>
            </div>
          </li>
        })}
      </ul>}
    </div>
    <footer><LockKeyhole size={14} />История на этом Mac</footer>
  </div>

  return overlay
    ? <dialog id="history-panel" aria-labelledby="history-title" ref={drawer} {...blockImport}
        onCancel={event => { event.preventDefault(); onClose() }}
        onClick={event => { if (event.target === event.currentTarget) onClose() }}>{panel}</dialog>
    : <aside id="history-panel" inert={leaving} aria-hidden={leaving} aria-labelledby="history-title" {...blockImport}>{panel}</aside>
}
