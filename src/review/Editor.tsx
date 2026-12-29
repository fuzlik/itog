import { useRef, useState } from 'react'
import { Check, LoaderCircle, Sparkles } from 'lucide-react'
import type { ItemKind } from '../engine/types.ts'
import type { Content } from './message.ts'

export const categories: Record<ItemKind, string> = {
  decision: 'Решение', task: 'Задача', question: 'Вопрос',
}
export type Suggest = (text: string, kind: ItemKind) => Promise<string>

interface EditorProps {
  draft: Content
  conflictQuestion?: string
  suggest?: Suggest
  onChange: (draft: Content) => void
  onSave: () => void
  onCancel: () => void
}

export default function Editor({ draft, conflictQuestion, suggest, onChange, onSave, onCancel }: EditorProps) {
  const request = useRef(0)
  const [pending, setPending] = useState(false)
  const [proposal, setProposal] = useState('')
  const [error, setError] = useState('')
  const [ask, setAsk] = useState(!!draft.question)
  const hiddenQuestion = useRef<Content | undefined>(undefined)
  const canSave = !!draft.text.trim() && (draft.kind !== 'task' || !ask || !!draft.question.trim())

  function dismiss() {
    request.current++
    setPending(false)
    setProposal('')
    setError('')
  }

  function change(patch: Partial<Content>) {
    dismiss()
    onChange({ ...draft, ...patch })
  }

  async function shorten() {
    if (!suggest) return
    const id = ++request.current
    setPending(true)
    setError('')
    try {
      const result = (await suggest(draft.text.trim(), draft.kind)).trim()
      if (id !== request.current) return
      if (!result) throw new Error()
      setProposal(result)
    } catch (reason) {
      if (id === request.current) setError(
        reason instanceof Error && reason.message || 'Не удалось сократить текст. Попробуйте ещё раз.',
      )
    } finally {
      if (id === request.current) setPending(false)
    }
  }

  return (
    <form className="rv-editor"
      onSubmit={event => { event.preventDefault(); if (canSave) onSave() }}
      onKeyDown={event => {
        if (event.key === 'Escape') {
          event.preventDefault()
          if (proposal || pending) dismiss()
          else onCancel()
        }
        if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
          event.preventDefault()
          if (canSave) onSave()
        }
      }}
    >
      <label className="rv-field">
        Категория
        <select value={draft.kind} onChange={event => change({ kind: event.target.value as ItemKind })}>
          {Object.entries(categories).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select>
      </label>
      <label className="rv-field">
        Текст пункта
        <textarea autoFocus required rows={3} value={draft.text} placeholder="Что важно передать команде?"
          onChange={event => change({ text: event.target.value })} />
      </label>
      {suggest && !proposal && (
        <button type="button" className="rv-link rv-accent" disabled={pending || !draft.text.trim()} onClick={shorten}>
          {pending ? <LoaderCircle className="rv-spinner" /> : <Sparkles />}
          {pending ? 'Сокращаю…' : 'Сократить с ИИ'}
        </button>
      )}
      {error && <span className="rv-accent" role="alert">{error}</span>}
      {proposal && (
        <div className="rv-panel" role="region" aria-label="Вариант ИИ">
          <strong>Вариант ИИ</strong>
          <p aria-live="polite">{proposal}</p>
          <div className="rv-actions">
            <button type="button" className="rv-link rv-accent" onClick={() => change({ text: proposal })}>
              <Check /> Применить
            </button>
            <button type="button" className="rv-link" onClick={dismiss}>Отклонить</button>
          </div>
        </div>
      )}
      {conflictQuestion && draft.kind === 'task' && (
        <label className="rv-check">
          <input type="checkbox" checked={ask} onChange={event => {
            const checked = event.target.checked
            setAsk(checked)
            // Restore an unsaved question only for the task it was written for.
            if (!checked) hiddenQuestion.current = draft
            const previous = hiddenQuestion.current
            const question = previous?.text.trim() === draft.text.trim() ? previous.question : conflictQuestion
            change({ question: checked ? question : '' })
          }} />
          Добавить вопрос о сроке
        </label>
      )}
      {draft.kind === 'task' && ask && (
        <label className="rv-field">
          Вопрос о сроке
          <textarea rows={2} value={draft.question} onChange={event => change({ question: event.target.value })} />
        </label>
      )}
      <div className="rv-actions">
        <button className="primary-btn" disabled={!canSave}>Сохранить</button>
        <button type="button" className="rv-link" onClick={onCancel}>Отмена</button>
      </div>
    </form>
  )
}
