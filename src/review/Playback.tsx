import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { AudioLines, Paperclip } from 'lucide-react'
import { AUDIO_ACCEPT, AUDIO_LIMIT, isRecording } from '../audio.ts'
import { durationLabel, timestampSeconds, type Recording } from '../input/draft.ts'
import type { Source } from '../engine/types.ts'
import { mac } from '../mac.ts'
import MacPlayer, { type MacControls } from './MacPlayer.tsx'

export type QuoteTime = (source: Source) => ReactNode
export type Attach = (index: number, file: File) => void

export function usePlayback(recordings: (Recording | undefined)[], names: string[], materials: string[], onAttach?: Attach) {
  const players = useRef<(HTMLAudioElement | null)[]>([])
  const native = useRef<(MacControls | null)[]>([])
  const [unavailable, setUnavailable] = useState<number[]>([])
  const [playing, setPlaying] = useState<{ material: number; at: string } | null>(null)

  useEffect(() => {
    setUnavailable(current => current.length ? [] : current)
    setPlaying(null)
  }, [recordings[0]?.file, recordings[1]?.file, recordings[0]?.audioId, recordings[1]?.audioId])

  const pauseOthers = useCallback((active?: number) => {
    players.current.forEach((player, index) => {
      if (index !== active) player?.pause()
    })
    native.current.forEach((player, index) => {
      if (index !== active) player?.pause()
    })
  }, [])

  const updateActive = useCallback((material: number, at?: string) => {
    setPlaying(current => at ? { material, at } : current?.material === material ? null : current)
  }, [])

  const cannotPlay = useCallback((index: number) => {
    updateActive(index)
    setUnavailable(current => current.includes(index) ? current : [...current, index])
  }, [updateActive])

  const quoteTime = useCallback(({ at, material, line }: Source) => {
    const recording = recordings[material]
    if (!at) return 'строка ' + line
    const seconds = timestampSeconds(at)
    if (!recording || unavailable.includes(material) || seconds >= recording.duration) return at
    const active = playing?.material === material && playing.at === at
    function play() {
      const control = native.current[material]
      if (control) return active ? control.pause() : control.playAt(seconds)
      const player = players.current[material]
      if (!player) return
      if (active) return player.pause()
      pauseOthers(material)
      player.currentTime = seconds
      updateActive(material, at)
      player.play().catch(reason => {
        if (reason.name !== 'AbortError') cannotPlay(material)
      })
    }
    return <button type="button" className="rv-timestamp" onClick={play} data-playing={active || undefined}
      aria-label={active ? 'Пауза' : 'Слушать с ' + at}>
      {at}
    </button>
  }, [recordings, unavailable, playing, pauseOthers, updateActive, cannotPlay])

  const files = materials.map((_, index) => recordings[index]?.file.name || names[index])
  const multiple = files.filter(Boolean).length > 1
  const controls = files.some(Boolean) && <div className="rv-recordings">
    {files.map((name, index) => {
      if (!name) return null
      const recording = recordings[index]
      const audioId = mac && recording?.audioId
      const failed = unavailable.includes(index)
      const local = recording?.file instanceof File ? recording.file : null
      return <div key={index} role="group" aria-label={'Запись ' + name}>
        <div className="rv-file">
          <AudioLines /><span className="audio-file-name" title={name}>{name}</span>
          {multiple && recording && !audioId && ' · ' + durationLabel(recording.duration)}
        </div>
        {failed ? <p role="status">{mac ? 'Не удалось воспроизвести запись. Прикрепите оригинал.' :
          'Браузер не может воспроизвести эту запись. Расшифровка доступна.'}</p>
          : audioId && recording ? <MacPlayer key={audioId} ref={player => { native.current[index] = player }}
              id={audioId} duration={recording.duration} text={materials[index]}
              onActive={at => updateActive(index, at)} onStart={() => pauseOthers(index)}
              onError={() => cannotPlay(index)} />
          : local ? <Player file={local} bind={player => { players.current[index] = player }}
              onError={() => cannotPlay(index)}
              onPlay={() => pauseOthers(index)}
              onPause={() => updateActive(index)} />
          : <p>В истории сохранена расшифровка без медиафайла.</p>}
        {mac && local && !audioId && <p className="rv-audio-warning" role="status">
          Звук не сохранился в истории. Прикрепите запись ещё раз.
        </p>}
        {mac && (failed || !audioId) && <AttachRecording index={index} onAttach={onAttach} />}
      </div>
    })}
    {recordings.some(Boolean) && <p>Спикеры не определяются. Имена можно добавить в материалах встречи.</p>}
  </div>

  return { controls, quoteTime, pause: () => pauseOthers() }
}

function AttachRecording({ index, onAttach }: { index: number; onAttach?: Attach }) {
  const picker = useRef<HTMLInputElement>(null)
  const [error, setError] = useState('')
  return <div className="rv-attach">
    <input type="file" hidden ref={picker} accept={AUDIO_ACCEPT} disabled={!onAttach}
      onChange={event => {
        const file = event.currentTarget.files?.[0]
        event.currentTarget.value = ''
        if (!file || !onAttach) return
        if (!isRecording(file)) return setError('Выберите исходную запись, например MP3, M4A или WAV.')
        if (!file.size) return setError('Запись пуста. Выберите другой файл.')
        if (file.size > AUDIO_LIMIT) return setError('Выберите запись размером до 1 ГиБ.')
        setError('')
        onAttach(index, file)
      }} />
    <button type="button" onClick={() => picker.current?.click()} disabled={!onAttach}>
      <Paperclip />Прикрепить запись
    </button>
    <span>Без повторного распознавания</span>
    {error && <span role="alert">{error}</span>}
  </div>
}

interface PlayerProps {
  file: File
  bind: (player: HTMLAudioElement | null) => void
  onError: () => void
  onPlay: () => void
  onPause: () => void
}

function Player({ file, bind, onError, onPlay, onPause }: PlayerProps) {
  const player = useRef<HTMLAudioElement>(null)
  useEffect(() => {
    const audio = player.current!
    const url = URL.createObjectURL(file)
    audio.src = url
    return () => {
      audio.pause()
      audio.removeAttribute('src')
      URL.revokeObjectURL(url)
    }
  }, [file])

  return <audio controls preload="metadata" aria-label={'Запись ' + file.name}
    ref={node => { player.current = node; bind(node) }} onError={onError} onPlay={onPlay} onPause={onPause} />
}
