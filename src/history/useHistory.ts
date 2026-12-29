import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { mac, type HistorySummary } from '../mac.ts'
import { historyRecord, readProtocol, type Session } from './protocol.ts'

export function useHistory(session: Session | null) {
  const [entries, setEntries] = useState<HistorySummary[]>([])
  const [loading, setLoading] = useState(!!mac)
  const [error, setError] = useState('')
  const [saved, setSaved] = useState<Session | null>(null)
  const [failed, setFailed] = useState<Session | null>(null)
  const [visible, setVisible] = useState(false)
  const listRequest = useRef(0)
  const panelTouched = useRef(false)
  const writing = useRef(false)
  const pending = useRef<Session | null>(null)
  const saveFailed = !!session && failed === session
  const autosaving = !!mac && !!session && saved !== session && !saveFailed

  function show(open: boolean) {
    panelTouched.current = true
    setVisible(open)
  }

  async function refresh() {
    if (!mac) return
    const request = ++listRequest.current
    setLoading(true)
    setError('')
    try {
      const list = await mac.postMessage({ action: 'historyList' })
      if (request !== listRequest.current) return
      setEntries(list)
      if (!panelTouched.current && list.length && window.matchMedia('(min-width: 1000px)').matches) {
        setVisible(true)
      }
    } catch {
      if (request === listRequest.current) setError('Не удалось загрузить историю встреч.')
    } finally {
      if (request === listRequest.current) setLoading(false)
    }
  }

  useEffect(() => {
    void refresh()
    return () => { ++listRequest.current }
  }, [])

  // Only one write in flight. If a user edits faster than the disk can write,
  // send the newest complete snapshot immediately after the current write.
  async function persist(current: Session) {
    if (!mac) return
    setFailed(null)
    pending.current = current
    if (writing.current) return
    writing.current = true
    try {
      while (pending.current) {
        const next: Session = pending.current
        pending.current = null
        try {
          const summary = await mac.postMessage({ action: 'historySave', ...historyRecord(next) })
          setEntries(old => [summary, ...old.filter(entry => entry.id !== next.id)])
          setSaved(next)
        } catch {
          if (!pending.current) setFailed(next)
        }
      }
    } finally {
      writing.current = false
    }
  }

  useLayoutEffect(() => {
    if (!session) {
      setSaved(null)
      setFailed(null)
    } else if (autosaving) {
      void persist(session)
    }
  }, [session, autosaving])

  async function open(id: string, commit: (next: Session) => void) {
    if (!mac) throw new Error('unavailable')
    const snapshot = readProtocol(await mac.postMessage({ action: 'historyLoad', id }))
    const next: Session = { ...snapshot, id, revision: 0 }
    // Reading a meeting must not change its timestamp or move it in the list.
    setSaved(next)
    setFailed(null)
    commit(next)
  }

  async function remove(id: string) {
    if (!mac) throw new Error('unavailable')
    await mac.postMessage({ action: 'historyDelete', id })
    setEntries(old => old.filter(entry => entry.id !== id))
  }

  return { entries, error, loading, visible, show, refresh, open, remove, autosaving, saveFailed,
    retry: () => setFailed(null) }
}
