import { useEffectEvent, useLayoutEffect } from 'react'
import { mac } from './mac.ts'

type MenuItem = 'new' | 'help' | 'theme' | 'history' | 'open' | 'save'

export function useMacMenu(actions: Partial<Record<MenuItem, () => void>>) {
  const dispatch = useEffectEvent((event: Event) => {
    const action = (event as CustomEvent<MenuItem>).detail
    if (Object.hasOwn(actions, action)) actions[action]?.()
  })
  useLayoutEffect(() => {
    if (!mac) return
    window.addEventListener('itog-menu', dispatch)
    return () => window.removeEventListener('itog-menu', dispatch)
  }, [])
}
