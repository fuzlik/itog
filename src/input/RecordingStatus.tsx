import { useEffect, useRef } from 'react'
import { AudioLines, CircleAlert, RotateCcw, X } from 'lucide-react'
import type { RecordingState } from './draft.ts'

interface StatusProps {
  recording: RecordingState
  onCancel: () => void
  onRetry: () => void
  onClose: () => void
  busy: boolean
}

const stages = { upload: 'Загрузка записи', decode: 'Подготовка звука', recognize: 'Распознавание речи', archive: 'Подготовка записи для истории', analyze: 'Подготовка протокола' }

export default function RecordingStatus({ recording, onCancel, onRetry, onClose, busy }: StatusProps) {
  const panel = useRef<HTMLDivElement>(null)
  const progress = 'progress' in recording ? recording.progress : null
  const percent = progress && progress.percent > 0 ? Math.min(100, Math.round(progress.percent)) : undefined
  const error = 'error' in recording ? recording.error : ''
  useEffect(() => {
    panel.current?.scrollIntoView({ block: 'nearest' })
  }, [recording.file, !!progress])

  return <div ref={panel} className={'recording-status' + (error ? ' failed' : '')}>
    <div className="recording-name">
      {error ? <CircleAlert size={18} /> : <AudioLines size={18} />}
      <b className="audio-file-name" title={recording.file.name}>{recording.file.name}</b>
      {!progress && <button type="button" className="icon-btn" aria-label="Убрать запись из очереди" onClick={onClose}><X size={17} /></button>}
    </div>
    {progress ? <>
      <div className="recording-stage">
        <span role="status"><span key={progress.stage}>{stages[progress.stage]}</span></span>
        {percent !== undefined && <span>{percent}%</span>}
      </div>
      <progress aria-label={stages[progress.stage]} max="100" value={percent} />
      <div className="recording-buttons">
        <span>{progress.stage === 'analyze' ? 'Расшифровка готова.' : 'Протокол откроется автоматически.'}</span>
        <button type="button" className="text-btn" onClick={onCancel}>
          <X size={16}/>{progress.stage === 'analyze' ? 'Отменить разбор' : 'Отменить распознавание'}
        </button>
      </div>
    </> : <div className="recording-buttons">
      <span role={error ? 'alert' : 'status'}>{error || 'Распознавание отменено.'}</span>
      <button type="button" className="text-btn" onClick={onRetry} disabled={busy}>
        <RotateCcw size={15}/> Повторить распознавание
      </button>
    </div>}
  </div>
}
