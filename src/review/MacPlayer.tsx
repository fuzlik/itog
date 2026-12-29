import { useEffectEvent, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type Ref } from 'react'
import { Pause, Play, RotateCcw, RotateCw } from 'lucide-react'
import { durationLabel, timestampSeconds } from '../input/draft.ts'
import { parseSources } from '../engine/source.ts'
import { mac, type PlayerEvent } from '../mac.ts'

export type MacControls = { playAt: (seconds: number) => void; pause: () => void }

interface MacPlayerProps {
  ref: Ref<MacControls>
  id: string
  duration: number
  text: string
  onActive: (at?: string) => void
  onStart: () => void
  onError: () => void
}

function format(seconds: number) {
  return durationLabel(Math.floor(seconds))
}

export default function MacPlayer({ ref, id, duration, text, onActive, onStart, onError }: MacPlayerProps) {
  const [player, setPlayer] = useState<PlayerEvent & { smooth?: boolean }>({ id, duration, position: 0, playing: false })
  const [scrub, setScrub] = useState<number | null>(null)
  const dragging = useRef(false)
  const mounted = useRef(false)
  const opened = useRef(false)
  const running = useRef(false)
  const playing = player.playing && !player.ended
  const position = scrub ?? player.position
  const total = player.duration
  const playLabel = playing ? 'Пауза записи' :
    position > 0 && !player.ended ? 'Продолжить воспроизведение' : 'Воспроизвести запись'
  const stamps = useMemo(() => !text?.trim() || text.length > 100_000 ? [] : parseSources({ materials: [text] })
    .flatMap(({ at }) => at ? [{ at, seconds: timestampSeconds(at) }] : [])
    .sort((a, b) => a.seconds - b.seconds), [text])

  // Only a change of active line needs to update the rest of the protocol.
  const active = useRef<string | undefined>(undefined)
  const receive = useEffectEvent((event: Event) => {
    const next = (event as CustomEvent<PlayerEvent>).detail
    if (next?.id !== id) return
    if (next.error) return onError()
    const length = next.duration > 0 ? next.duration : duration
    const time = Math.min(length, Math.max(0, next.position))
    running.current = next.playing && !next.ended
    // Interpolate normal 250 ms updates only. Seeking and pausing must snap.
    setPlayer(previous => ({ ...next, duration: length, position: time,
      smooth: previous.playing && next.playing && time > previous.position && time - previous.position < 0.5 }))
    const at = running.current ? stamps.findLast(stamp => stamp.seconds <= time)?.at : undefined
    if (active.current !== at) {
      active.current = at
      onActive(at)
    }
  })

  useLayoutEffect(() => {
    mounted.current = true
    window.addEventListener('itog-player', receive)
    return () => {
      mounted.current = false
      window.removeEventListener('itog-player', receive)
      if (opened.current) void mac?.postMessage({ action: 'playback', op: 'stop', id }).catch(() => {})
    }
  }, [id])

  function command(op: 'play' | 'pause' | 'seek', seconds?: number) {
    opened.current = true
    if (op === 'play') {
      onStart()
      running.current = true
    }
    void mac?.postMessage({ action: 'playback', op, id, ...(seconds === undefined ? {} : { seconds }) })
      .catch(() => { if (mounted.current) onError() })
  }

  useImperativeHandle(ref, () => ({
    playAt: seconds => command('play', seconds),
    pause: () => { if (running.current) command('pause') },
  }))

  function seek(value: number) {
    const seconds = Math.max(0, Math.min(total, value))
    setPlayer(current => ({ ...current, position: seconds, ended: seconds >= total, smooth: false }))
    command('seek', seconds)
  }

  return <div className="rv-player" data-running={playing || undefined}>
    <button type="button" className="rv-play" aria-label={playLabel} title={playLabel}
      onClick={() => playing ? command('pause') : command('play', position > 0 && !player.ended ? position : undefined)}>
      {playing ? <Pause /> : <Play />}
    </button>
    <button type="button" aria-label="На 10 секунд назад" title="На 10 секунд назад"
      onClick={() => seek(position - 10)}><RotateCcw /><span>10</span></button>
    <button type="button" aria-label="На 10 секунд вперёд" title="На 10 секунд вперёд"
      onClick={() => seek(position + 10)}><RotateCw /><span>10</span></button>
    <span className="rv-counter">{format(position)}</span>
    <div className="rv-track">
      <div className="rv-progress" aria-hidden="true">
        <span data-smooth={player.smooth && scrub === null || undefined}
          style={{ width: (position / total * 100) + '%' }} />
      </div>
      <input type="range" min={0} max={total} step={0.1} value={position}
        aria-label="Позиция воспроизведения" aria-valuetext={format(position) + ' из ' + format(total)}
        onKeyDown={event => {
          if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
            event.preventDefault()
            seek(position + (event.key === 'ArrowRight' ? 1 : -1))
          }
        }}
        onPointerDown={event => {
          dragging.current = true
          event.currentTarget.setPointerCapture(event.pointerId)
        }}
        onChange={event => {
          const value = event.currentTarget.valueAsNumber
          if (dragging.current) setScrub(value)
          else seek(value)
        }}
        onPointerUp={event => {
          if (dragging.current) seek(event.currentTarget.valueAsNumber)
          dragging.current = false
          setScrub(null)
        }}
        onPointerCancel={() => { dragging.current = false; setScrub(null) }} />
    </div>
    <span className="rv-counter">{format(total)}</span>
  </div>
}
