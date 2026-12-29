import { flushSync } from 'react-dom'

const reduced = matchMedia('(prefers-reduced-motion: reduce)')
const desktop = matchMedia('(min-width: 1000px)')
const running = new Set<Animation>()

function settle() {
  for (const animation of running) animation.finish()
}
reduced.addEventListener('change', settle)
desktop.addEventListener('change', settle)
document.addEventListener('visibilitychange', settle)

function slide(node: HTMLElement, from: string, to: string, done?: () => void) {
  const animation = node.animate([{ transform: from }, { transform: to }], {
    duration: 220, easing: 'cubic-bezier(.22,.74,.19,1)', fill: done ? 'both' : 'backwards',
  })
  running.add(animation)
  animation.finished.then(() => {
    if (running.delete(animation)) done?.()
  }, () => running.delete(animation))
}

// Record the old and new bounds once. Only transform the live elements between
// them, without copying a full window or reflowing a long meeting every frame.
export function moveHistory(open: boolean, show: (open: boolean) => void, retain: (leaving: boolean) => void) {
  if (reduced.matches || document.hidden || !desktop.matches) {
    retain(false)
    return show(open)
  }

  const panel = document.querySelector<HTMLElement>('aside#history-panel')
  const panelLeft = panel?.getBoundingClientRect().left
  const elements = document.querySelectorAll<HTMLElement>(
    '.prism-scene, .wordmark, .hero h1, .hero-actions, .hero p, .support button, .intake, .review')
  const before = Array.from(elements, node => ({ node, rect: node.getBoundingClientRect() }))
  for (const animation of running) animation.cancel()
  running.clear()

  flushSync(() => {
    retain(!open && !!panel)
    show(open)
  })

  const next = document.querySelector<HTMLElement>('aside#history-panel')
  const width = next?.offsetWidth ?? 0
  const positions = before.map(({ node, rect }) => ({ node, rect, end: node.getBoundingClientRect() }))
  for (const { node, rect, end } of positions) {
    if (!rect.width || !end.width) continue
    const dx = rect.x - end.x, dy = rect.y - end.y
    const scale = node.classList.contains('prism-scene') ? rect.width / end.width
      : node.matches('h1') ? rect.height / end.height : 1
    if (Math.abs(dx) + Math.abs(dy) < .5 && scale === 1) continue
    const resize = node.matches('h1') ? `scale(${scale})` : `scaleX(${scale})`
    slide(node, `translate3d(${dx}px,${dy}px,0) ${resize}`, 'none')
  }
  if (next) slide(next, `translate3d(${panelLeft ?? -width}px,0,0)`,
    `translate3d(${open ? 0 : -width}px,0,0)`, open ? undefined : () => retain(false))
}
