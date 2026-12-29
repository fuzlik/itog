import { useId, useImperativeHandle, useRef, useState, type Ref } from 'react'
import { Check, CircleCheck, CircleHelp, EyeOff, Pencil, Quote, Split, SquareCheck, Undo2 } from 'lucide-react'
import Editor, { categories, type Suggest } from './Editor.tsx'
import type { QuoteTime } from './Playback.tsx'
import { optionSource, primarySource } from './context.ts'
import { choose, deadlineQuestion, pendingCheck, resolveCheck, save, selectedOption, toggleSplit, undo, type Row } from './message.ts'

interface EntryProps {
  row: Row
  labels: string[]
  suggest?: Suggest
  quoteTime: QuoteTime
  onChange: (row: Row) => void
  onDiscard: () => void
  expanded?: boolean
  reveal?: Ref<() => void>
}

const icons = { decision: CircleCheck, task: SquareCheck, question: CircleHelp }
const keepQuestion = {
  cancel: 'Оставить вопрос об отмене',
  time: 'Оставить вопрос о сроке',
  owner: 'Оставить вопрос об исполнителе',
}

export default function Entry({ row, labels, quoteTime, suggest, onChange, onDiscard, expanded, reveal }: EntryProps) {
  const { item, versions, draft, added, excluded, separated, parts } = row
  const { sources, links, conflict, review } = item
  // Mount quotes on first use, then keep them for the reverse transition.
  const [disclosed, setOpen] = useState<boolean | 'jump' | undefined>(expanded)
  const open = !!disclosed
  const id = useId()
  const heading = useRef<HTMLElement>(null)
  const { kind, text, question } = draft ?? versions[0]
  const Icon = icons[kind]
  const changed = versions.length > 1
  const confirmed = changed && versions[0].checked && text === versions[1].text && kind === versions[1].kind &&
    question === versions[1].question

  // The target stays mounted in the hidden tab. Open it in the same commit
  // as the tab switch, then focus the row after its quotes are laid out.
  useImperativeHandle(reveal, () => () => {
    setOpen('jump')
    requestAnimationFrame(() => {
      heading.current?.focus({ preventScroll: true })
      heading.current?.scrollIntoView({ block: 'start', behavior: 'instant' })
    })
  }, [])

  function refocus() {
    requestAnimationFrame(() => heading.current?.focus({ preventScroll: true }))
  }

  if (separated && parts) {
    return (
      <section className="rv-separated" tabIndex={-1} ref={heading} aria-label="Разделённые задачи">
        <div className="rv-separation">
          <span><Split /> Задачи разделены</span>
          <button type="button" disabled={parts.some(part => part.draft)}
            onClick={() => { onChange(toggleSplit(row)); refocus() }}>
            <Undo2 /> Отменить разделение
          </button>
        </div>
        {parts.map((part, index) => (
          <Entry key={part.item.id} row={part} labels={labels} quoteTime={quoteTime} suggest={suggest} expanded
            onChange={next => onChange({ ...row, parts: parts.with(index, next) })} onDiscard={onDiscard} />
        ))}
      </section>
    )
  }

  const source = primarySource(item)
  const showTimes = conflict && kind === 'task' && !excluded && !draft
  const selection = showTimes ? selectedOption(row) : -1
  const pending = pendingCheck(row)
  const toggleLabel = open ? 'Скрыть цитаты' : 'Показать цитаты'
  const stampId = id + '-stamp'
  return (
    <article className={'rv-line' + (excluded && !item.excludedByDefault ? ' rv-excluded' : '')}
      id={'rv-entry-' + item.id} tabIndex={-1} ref={heading}>
      <h2><Icon />{categories[kind]}</h2>
      <div className="rv-detail">
        {draft ? (
          <Editor draft={draft} suggest={suggest} conflictQuestion={conflict && deadlineQuestion(row, text.trim())}
            onChange={next => {
              // Keep a user-written question verbatim. A generated question
              // may still address the old assignee after editing the task.
              if (conflict && next.text !== draft.text && draft.question === conflict.question) {
                next = { ...next, question: deadlineQuestion(row, next.text.trim()) }
              }
              onChange({ ...row, draft: next })
            }}
            onSave={() => { onChange(save(row, draft)); refocus() }}
            onCancel={() => {
              if (added && !versions[0].text) onDiscard()
              else { onChange({ ...row, draft: undefined }); refocus() }
            }} />
        ) : (
          <p>{source ? <label htmlFor={stampId}>{text}</label> : text}</p>
        )}
        {!excluded && links.map(link => <span className="rv-url" key={link}>{link}</span>)}
        {showTimes && (
          <div role="group" aria-label="Срок задачи" className="rv-choice">
            <span>{question ? (pending ? 'Уточнить срок' : 'Срок оставлен вопросом') :
              selection >= 0 ? 'Срок выбран' : 'Сроки в источниках'}</span>
            {conflict.options.map((option, index) => {
              const selected = selection === index
              const origin = optionSource(item, index, labels)
              return <button type="button" key={index} aria-label={option.label} aria-description={origin}
                aria-pressed={selected} onClick={() => onChange(choose(row, selected ? -1 : index))}>
                {selected && <Check />} {option.label}{origin && ' · ' + origin}
              </button>
            })}
          </div>
        )}
        {review && !draft && pending && (
          <div role="group" aria-label={pending} className="rv-choice rv-confirm">
            <span>{pending}</span>
            {review.options.map((option, index) => (
              <button type="button" key={index} title={option.text}
                onClick={() => { onChange(resolveCheck(row, index)); refocus() }}>
                {option.label === 'Оставить вопрос' ? keepQuestion[review.type] : option.label}
              </button>
            ))}
            {!review.options.some(option => option.text === text && option.kind === kind) &&
              <button type="button" onClick={() => { onChange(resolveCheck(row)); refocus() }}>
                {kind === 'question' ? keepQuestion[review.type] : 'Подтвердить текущий вариант'}
              </button>}
          </div>
        )}
        {!excluded && !draft && (added || changed) && (
          <div className="rv-edited">
            {added ? 'Добавлено вами' : confirmed ? 'Проверено' : 'Ваша правка'}
            {changed && <button type="button" title="Отменить правку" aria-label="Отменить правку"
              onClick={() => { onChange(undo(row)); refocus() }}><Undo2 /></button>}
          </div>
        )}
      </div>

      <div className="rv-tail">
        {source && (
          <button type="button" id={stampId} className="rv-stamp" aria-expanded={open} aria-controls={id}
            title={toggleLabel} aria-label={toggleLabel + ' · ' + text} onClick={() => setOpen(!open)}>
            <Quote /> {source.at || 'стр. ' + source.line}
          </button>
        )}
        {excluded ? (
          <button type="button" className="rv-restore" onClick={() => { onChange({ ...row, excluded: false }); refocus() }}>
            {item.excludedByDefault ? 'Добавить в итог' : <><Undo2 /> Вернуть</>}
          </button>
        ) : !draft && (
          <div className="rv-tools">
            <button type="button" title="Изменить" aria-label="Изменить"
              onClick={() => { onChange({ ...row, draft: versions[0] }); setOpen(true) }}><Pencil /></button>
            <button type="button" title="Исключить" aria-label="Исключить"
              onClick={() => { onChange({ ...row, excluded: true }); refocus() }}><EyeOff /></button>
          </div>
        )}
      </div>

      {source && (
        <div id={id} className="rv-disclosure" inert={!open} aria-hidden={!open} data-jump={disclosed === 'jump' || undefined}>
          {disclosed !== undefined && <div className="rv-quotes">
            {sources.map((quote, index) => (
              <blockquote key={index}>
                <span>{[labels[quote.material], quote.speaker].filter(Boolean).join(' · ')} · {quoteTime(quote)}</span>
                <div>«{quote.text}»</div>
              </blockquote>
            ))}
            {showTimes && (
              <div className="rv-actions">
                <button type="button" aria-pressed={!pending && !!question} onClick={() => onChange(choose(row, -1))}>
                  <CircleHelp /> Оставить вопрос
                </button>
                {conflict.split.length > 1 && (
                  <button type="button" onClick={() => { onChange(toggleSplit(row)); refocus() }}>
                    <Split /> Это разные задачи
                  </button>
                )}
              </div>
            )}
          </div>}
        </div>
      )}
    </article>
  )
}
