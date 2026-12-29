import { createRef, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { ArrowLeft, Check, ChevronDown, ChevronRight, Copy, Download, ListChecks, MessageCircle, Plus, TextSelect } from 'lucide-react'
import { labelsFor, type Recording } from '../input/draft.ts'
import { mac } from '../mac.ts'
import { useMacMenu } from '../useMacMenu.ts'
import { usePlayback, type Attach } from './Playback.tsx'
import type { Suggest } from './Editor.tsx'
import Entry from './Entry.tsx'
import Transcript from './Transcript.tsx'
import { meetingDetails } from './context.ts'
import { activeRows, messageText, newRow, pendingCheck, protocolText, type Row } from './message.ts'
import './review.css'

export type ExportState = 'disabled' | 'ready' | 'saving'

interface ReviewProps {
  rows: Row[]
  setRows: (change: (current: Row[]) => Row[]) => void
  recordingNames: string[]
  title: string
  date: string
  materials: string[]
  recordings?: (Recording | undefined)[]
  onBack: () => void
  onAttach?: Attach
  suggest?: Suggest
  onExportState?: (state: ExportState) => void
  enableSaveMenu?: boolean
}

const tabs = [
  { id: 'review', label: 'Протокол' },
  { id: 'words', label: 'Расшифровка' },
  { id: 'chat', label: 'Для чата' },
] as const

interface CheckTarget {
  id: string
  reason: string
  text: string
  reveal: RefObject<(() => void) | null>
}

const plurals = new Intl.PluralRules('ru')
const previewLimit = 3

function Checks({ items, onReview }: { items: CheckTarget[]; onReview: () => void }) {
  const [all, setAll] = useState(false)
  const form = plurals.select(items.length)
  const noun = form === 'one' ? 'пункт' : form === 'few' ? 'пункта' : 'пунктов'
  return <section className="rv-checks" aria-labelledby="rv-checks-heading">
    <h2 id="rv-checks-heading" aria-live="polite" aria-atomic="true">
      <ListChecks aria-hidden="true" />Нужно проверить {items.length} {noun}
    </h2>
    {(all ? items : items.slice(0, previewLimit)).map(({ id, reason, text, reveal }) => (
      <button key={id} type="button" className="rv-jump" aria-controls={'rv-entry-' + id}
        aria-label={'Проверить пункт «' + text + '». ' + reason}
        onClick={() => { onReview(); reveal.current?.() }}>
        <span>{reason}</span>
        <span>{text}</span>
        <ChevronRight aria-hidden="true" />
      </button>
    ))}
    {items.length > previewLimit && <button type="button" className="rv-more-checks"
      aria-expanded={all} onClick={() => setAll(!all)}>
      {all ? 'Свернуть' : 'Показать ещё ' + (items.length - previewLimit)}<ChevronDown aria-hidden="true" />
    </button>}
  </section>
}

export default function Review({ rows, setRows, recordingNames, title, date, materials, recordings = [], onBack, suggest,
  onExportState, enableSaveMenu, onAttach }: ReviewProps) {
  const playback = usePlayback(recordings, recordingNames, materials, onAttach)
  const [tab, setTab] = useState<typeof tabs[number]['id']>('review')
  const [openedWords, setOpenedWords] = useState(false)
  const toolbar = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const bar = toolbar.current!
    const selected = bar.querySelector<HTMLElement>('[aria-pressed=true]')!
    function align() {
      if (!selected.offsetWidth) return
      bar.style.setProperty('--tab-start', selected.offsetLeft + 'px')
      bar.style.setProperty('--tab-width', selected.offsetWidth + 'px')
    }
    align()
    const observer = new ResizeObserver(align)
    observer.observe(bar)
    for (const button of bar.children) observer.observe(button)
    return () => observer.disconnect()
  }, [tab])
  const [showOthers, setShowOthers] = useState(false)
  const [feedback, setFeedback] = useState<'copied' | 'manual' | null>(null)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState(false)
  const pendingSave = useRef(false)
  const preview = useRef<HTMLDivElement>(null)
  const addButton = useRef<HTMLButtonElement>(null)
  const additionId = useRef(rows.reduce((max, row) => row.added ? Math.max(max, Number(row.item.id) || 0) : max, 0))
  const message = useMemo(() => messageText(rows, title, date), [rows, title, date])
  const editing = activeRows(rows).some(row => row.draft)
  const canCopy = !!message && !editing
  const canSave = canCopy && !saving
  const recorded = recordings.some(Boolean)
  const archived = !recorded && recordingNames.some(Boolean)
  const { materialNames, metadata } = useMemo(() => meetingDetails(labelsFor(materials), recordings, date),
    [materials, recordings, date])
  useLayoutEffect(() => {
    onExportState?.(saving ? 'saving' : canSave ? 'ready' : 'disabled')
  }, [onExportState, canSave, saving])
  useMacMenu({ save: enableSaveMenu ? download : undefined })
  // The sidebar, theme and tab can change without rebuilding every protocol row.
  const { primary, others, checks } = useMemo(() => {
    const primary: number[] = []
    const others: number[] = []
    const checks: CheckTarget[] = []
    rows.forEach((row, index) => {
      if (row.item.excludedByDefault && row.excluded) others.push(index)
      else primary.push(index)
    })

    function renderEntry(index: number) {
      const row = rows[index]
      const reason = pendingCheck(row)
      const check = reason ? { id: row.item.id, reason, text: row.versions[0].text, reveal: createRef<() => void>() } : undefined
      if (check) checks.push(check)
      return <Entry key={row.added ? 'custom-' + row.item.id : 'item-' + row.item.id}
        row={row} labels={materialNames} suggest={suggest} quoteTime={playback.quoteTime} reveal={check?.reveal}
        onChange={next => {
          setRows(current => current.with(index, next))
          if (row.item.excludedByDefault && row.excluded !== next.excluded) {
            requestAnimationFrame(() => document.getElementById('rv-entry-' + row.item.id)?.focus())
          }
        }}
        onDiscard={() => {
          setRows(current => current.filter(entry => entry !== row))
          addButton.current?.focus()
        }} />
    }

    return { primary: primary.map(renderEntry), others: others.map(renderEntry), checks }
  }, [rows, materialNames, suggest, playback.quoteTime, setRows])

  useEffect(() => { setFeedback(null) }, [message, editing, tab])
  useEffect(() => {
    if (feedback !== 'copied') return
    const id = setTimeout(() => setFeedback(null), 2400)
    return () => clearTimeout(id)
  }, [feedback])

  function selectText() {
    const area = preview.current
    if (!area || area.textContent !== message || area.closest('[hidden]')) return
    area.focus({ preventScroll: true })
    const range = document.createRange()
    range.selectNodeContents(area)
    const selection = window.getSelection()
    selection?.removeAllRanges()
    selection?.addRange(range)
    setFeedback('manual')
  }

  async function copy() {
    if (!canCopy) return
    try {
      if (mac) await mac.postMessage({ action: 'copy', text: message })
      else await navigator.clipboard.writeText(message)
      if (preview.current?.textContent === message) setFeedback('copied')
    } catch {
      selectText()
    }
  }

  async function download() {
    if (!canSave || pendingSave.current) return
    const text = protocolText(rows, title, date)
    const titlePart = title.trim().replace(/[\\/:*?"<>|]/g, '-').slice(0, 100)
    const name = ['Протокол', titlePart, date].filter(Boolean).join(' — ') + '.txt'
    if (mac) {
      pendingSave.current = true
      setSaving(true)
      setSaveError(false)
      try {
        // A false reply means the user dismissed the save panel.
        await mac.postMessage({ action: 'save', name, text })
      } catch {
        setSaveError(true)
      } finally {
        setSaving(false)
        pendingSave.current = false
      }
      return
    }
    const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }))
    const link = document.createElement('a')
    link.href = url
    link.download = name
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  return (
    <main className="review flow" data-player={mac && recordings.some(recording => recording?.audioId) || undefined}>
      <div className="rv-heading">
        <span className="swatch" aria-hidden="true" />
        <div>
          <h1 tabIndex={-1}>{title.trim() || 'Итоги встречи'}</h1>
          <div className="rv-meta">{metadata.map((value, i) => <span key={i}>{value}</span>)}</div>
        </div>
        <button type="button" className="rv-back" aria-label="К материалам" title="К материалам" disabled={saving}
          onClick={() => { playback.pause(); onBack() }}>
          <ArrowLeft /><span>К материалам</span>
        </button>
      </div>
      {playback.controls}
      <div ref={toolbar} className="rv-toolbar" role="group" aria-label="Содержание встречи">
        {tabs.map(({ id, label }) => (
          <button type="button" key={id} aria-controls={'rv-' + id} aria-pressed={tab === id}
            aria-label={label} onClick={() => {
              if (id === 'words') setOpenedWords(true)
              setTab(id)
            }}>
            {id === 'chat' && <MessageCircle />}<span>{label}</span>
          </button>
        ))}
      </div>

      {tab !== 'words' && checks.length > 0 && <Checks items={checks} onReview={() => setTab('review')} />}

      <section id="rv-review" aria-label="Пункты протокола" hidden={tab !== 'review'}>
        {!rows.length && (recorded || archived) && <p className="rv-empty">
          Не нашлось решений, задач или вопросов. Откройте расшифровку или добавьте пункт вручную.
        </p>}
        {primary}
        {others.length > 0 && <>
          <button type="button" className="rv-others" aria-expanded={showOthers} aria-controls="rv-other-rows"
            onClick={() => setShowOthers(!showOthers)}>
            Другие фрагменты · {others.length} <ChevronDown />
          </button>
          <div id="rv-other-rows" hidden={!showOthers}>{showOthers && others}</div>
        </>}
      </section>

      <section id="rv-words" aria-label="Исходные материалы" hidden={tab !== 'words'}>
        {openedWords && <Transcript materials={materials} labels={materialNames} quoteTime={playback.quoteTime} />}
      </section>

      <section id="rv-chat" aria-label="Сообщение для команды" hidden={tab !== 'chat'}>
        <div className="rv-message" ref={preview} tabIndex={0} role="region" aria-label="Текст сообщения">
          {message || <span>Добавьте или верните хотя бы один пункт.</span>}
        </div>
      </section>

      {tab !== 'words' && <div className="rv-footer">
        {tab === 'review' ? (
          <button type="button" ref={addButton} className="rv-add"
            onClick={() => {
              const row = newRow(String(++additionId.current))
              setRows(current => [...current, row])
            }}>
            <Plus /> Добавить пункт
          </button>
        ) : <>
          <button type="button" className="rv-solid" onClick={copy} disabled={!canCopy}>
            {feedback === 'copied' ? <><Check /> Скопировано</> : <><Copy /> Скопировать</>}
          </button>
          <button type="button" onClick={selectText} disabled={!canCopy}><TextSelect /> Выделить текст</button>
        </>}
        {(recorded || mac) && <button type="button" className="rv-download" onClick={download} disabled={!canSave}>
          <Download /> {mac ? 'Сохранить протокол' : 'Скачать протокол'}
        </button>}
      </div>}
      {saveError && <p className="rv-feedback" role="alert">
        Не удалось сохранить протокол. Повторите сохранение и выберите другую папку.
      </p>}
      {tab === 'chat' && <p role="status" className="rv-feedback">
        {editing ? 'Сохраните правки в протоколе, чтобы скопировать сообщение.' :
          feedback === 'manual' && mac ? 'Скопируйте выделенный текст через ⌘C.' :
          feedback === 'manual' ? (window.matchMedia('(pointer:coarse)').matches
            ? 'Скопируйте выделенный текст через меню устройства.'
            : 'Скопируйте выделенный текст через ⌘C или Ctrl+C.') :
          feedback === 'copied' ? 'Сообщение скопировано' : ''}
      </p>}
    </main>
  )
}
