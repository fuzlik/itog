import { useState } from 'react'
import { Modal } from '../Modal.tsx'
import { activeRows, type Row } from './message.ts'
import { applyRebuild, type Rebuild } from './rebuild.ts'
import { categories } from './Editor.tsx'
import './rebuild.css'

function Preview({ row }: { row: Row }) {
  return activeRows([row]).map((part, i) => {
    const { text, kind, question } = part.draft ?? part.versions[0]
    const conflict = part.item.conflict
    return <span className="revision-preview" key={i}>
      <small>{part.excluded ? 'Исключено из итога' : categories[kind]}{part.draft && ' · Черновик'}</small>
      <span>{text || 'Пустой пункт'}</span>
      {question && <span>{question}</span>}
      {question && conflict && <small>{conflict.options.map(o => o.label).join(' или ')}</small>}
      {part.item.links.filter(link => !text.includes(link)).map(link => <small key={link}>{link}</small>)}
    </span>
  })
}

interface Props {
  plan: Rebuild
  onApply: (rows: Row[]) => void
  onClose: () => void
}

export default function RebuildDialog({ plan, onApply, onClose }: Props) {
  const [selection, select] = useState<Map<number, boolean>>(new Map())
  const complete = selection.size === plan.choices.length
  function apply() {
    const keep = new Set([...selection].filter(([, value]) => value).map(([index]) => index))
    if (complete) onApply(applyRebuild(plan, keep))
  }
  return <Modal heading="Сверьте правки" onClose={onClose}>
    <p>Выберите, что оставить в протоколе. Правки в неизменившихся пунктах сохранятся автоматически.</p>
    <div className="revision-list">
      {plan.choices.map(({ previous, target }, i) => {
        const updated = target === undefined ? undefined : plan.rows[target]
        return <fieldset key={i}>
          <legend>{plan.choices.length > 1 && (i + 1) + '. '}
            {updated ? 'Пункт изменился' : 'Совпадение не найдено'}</legend>
          <div className="revision-cards">
            {[true, false].map(keep => {
              const row = keep ? previous : updated
              const title = keep ? (updated ? 'Ваша правка' : 'Добавить отдельно') :
                (updated ? 'Новый разбор' : 'Не добавлять')
              return <label key={title}>
                <span className="revision-heading">
                  <input type="radio" name={'edit-' + i} checked={selection.get(i) === keep}
                    onChange={() => select(old => new Map(old).set(i, keep))} />
                  {title}
                </span>
                {row ? <Preview row={row} /> : <span className="revision-preview">Оставить только пункты из нового разбора.</span>}
              </label>
            })}
          </div>
        </fieldset>
      })}
    </div>
    <div className="modal-actions">
      {plan.choices.length > 1 && <span role="status">Выбрано {selection.size} из {plan.choices.length}</span>}
      <button type="button" className="quiet-btn" onClick={onClose}>Отмена</button>
      <button type="button" className="primary-btn" disabled={!complete} onClick={apply}>Применить</button>
    </div>
  </Modal>
}
