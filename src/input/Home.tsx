import { useEffect, useRef, useState } from 'react'
import { AlignLeft, ArrowUpFromLine, ArrowUpRight } from 'lucide-react'
import { AUDIO_ACCEPT, MATERIAL_ACCEPT } from '../audio.ts'
import { useMacMenu } from '../useMacMenu.ts'
import './home.css'

interface HomeProps {
  onText: (text: string) => void
  onFiles: (files: FileList) => void
  onExample: () => void
  disabled: boolean
}

export default function Home({ onText, onFiles, onExample, disabled }: HomeProps) {
  const picker = useRef<HTMLInputElement>(null)
  const [drag, setDrag] = useState(false)
  function chooseFile(accept: string) {
    if (disabled || !picker.current) return
    picker.current.accept = accept
    picker.current.click()
  }
  useMacMenu({ open: () => chooseFile(MATERIAL_ACCEPT) })
  useEffect(() => {
    if (disabled) return
    const events = new AbortController()
    const { signal } = events
    window.addEventListener('paste', event => {
      const text = event.clipboardData?.getData('text/plain')
      if (!text?.trim() || event.defaultPrevented) return
      event.preventDefault()
      onText(text)
    }, { signal })
    window.addEventListener('dragover', event => {
      if (!event.dataTransfer?.types.includes('Files')) return
      event.preventDefault()
      setDrag(true)
    }, { signal })
    window.addEventListener('dragleave', event => {
      if (!event.relatedTarget) setDrag(false)
    }, { signal })
    window.addEventListener('drop', event => {
      setDrag(false)
      if (!event.dataTransfer?.files.length) return
      event.preventDefault()
      onFiles(event.dataTransfer.files)
    }, { signal })
    return () => events.abort()
  }, [disabled, onFiles, onText])

  return <main className="landing">
    <div className="hero">
      <h1 tabIndex={-1}><span>Новая</span><br/><span>встреча</span></h1>
      <div className="hero-actions">
        <input hidden type="file" ref={picker} accept={AUDIO_ACCEPT} disabled={disabled}
          onChange={event => {
            if (event.currentTarget.files?.length) onFiles(event.currentTarget.files)
            event.currentTarget.value = ''
          }} />
        <button type="button" className="primary-btn" disabled={disabled} onClick={() => chooseFile(AUDIO_ACCEPT)}>
          <ArrowUpFromLine size={17}/>Загрузить запись
        </button>
        <button type="button" className="quiet-btn" disabled={disabled} onClick={() => onText('')}>
          <AlignLeft size={17}/>Вставить текст
        </button>
      </div>
      <p>Аудио или видео до 2 часов</p>
    </div>
    <div className="support">
      <button type="button" className="text-btn" disabled={disabled} onClick={onExample}>
        <span className="swatch" aria-hidden="true"/>Открыть пример<ArrowUpRight size={15}/>
      </button>
    </div>
    {drag && <div className="drop-overlay" role="status"><ArrowUpFromLine/>Перетащите файл сюда</div>}
  </main>
}
