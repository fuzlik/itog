import { useLayoutEffect, useRef } from 'react'

export default function Prism() {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const layer = ref.current!
    const motion = matchMedia('(prefers-reduced-motion: no-preference) and (hover: hover) and (pointer: fine)')
    let frame = 0, last = 0
    let x = 0, y = 0, targetX = 0, targetY = 0

    // Sample the most recent pointer position only once per frame. Use elapsed
    // time so 30, 60 and 120 Hz windows settle at the same speed.
    function step(time: number) {
      const dt = last ? Math.max(0, time - last) : 16
      const follow = 1 - Math.exp(-dt / 42)
      x += (targetX - x) * follow
      y += (targetY - y) * follow
      const settled = Math.abs(x - targetX) + Math.abs(y - targetY) < .002
      if (settled) { x = targetX; y = targetY }
      if (!x && !y) layer.style.removeProperty('--tilt')
      else layer.style.setProperty('--tilt', `translate3d(${x * 23}px, ${y * 25}px, 0) rotate(${(x - y) * .7}deg)`)
      last = settled ? 0 : time
      frame = settled ? 0 : requestAnimationFrame(step)
    }

    function move(event: PointerEvent) {
      if (event.pointerType !== 'mouse') return
      const room = Math.min(1, innerWidth / 720, innerHeight / 620)
      targetX = (event.clientX / innerWidth - .5) * room
      targetY = (event.clientY / innerHeight - .5) * room
      if (!frame) frame = requestAnimationFrame(step)
    }
    function reset() {
      cancelAnimationFrame(frame)
      frame = last = x = y = targetX = targetY = 0
      layer.style.removeProperty('--tilt')
    }
    function sync() {
      if (motion.matches && !document.hidden) window.addEventListener('pointermove', move)
      else { window.removeEventListener('pointermove', move); reset() }
    }
    sync()
    motion.addEventListener('change', sync)
    document.addEventListener('visibilitychange', sync)
    document.documentElement.addEventListener('pointerleave', reset)
    window.addEventListener('blur', reset)
    return () => {
      document.documentElement.removeAttribute('data-prism-launch')
      reset()
      window.removeEventListener('pointermove', move)
      window.removeEventListener('blur', reset)
      document.removeEventListener('visibilitychange', sync)
      document.documentElement.removeEventListener('pointerleave', reset)
      motion.removeEventListener('change', sync)
    }
  }, [])

  return <div className="prism-scene" aria-hidden="true">
    <div className="prism" ref={ref}>
      {['light', 'dark'].map(theme => <picture key={theme} className={'prism-' + theme}>
        <source media="(max-width: 600px)" srcSet={'./prism/' + theme + '-portrait.webp'} />
        <img alt="" decoding="async" src={'./prism/' + theme + '.webp'} />
      </picture>)}
    </div>
  </div>
}
