import type { ItemKind } from './engine/types.ts'
import type { Transcript } from './audio.ts'

type Theme = 'light' | 'dark'
export type HistorySummary = {
  id: string
  title: string
  date: string
  preview: string
  updatedAt: number
  createdAt: number
}

export type PlayerEvent = {
  id: string
  position: number
  duration: number
  playing: boolean
  ended?: boolean
  error?: boolean
}

type MacCommands = {
  info: [unknown, { audio: boolean; ai: boolean; theme: Theme | null }]
  theme: [{ theme: Theme }, true]
  state: [{ dirty: boolean; busy: boolean; canOpen: boolean; canSave: boolean; autosaving: boolean; saveFailed: boolean }, true]
  historyList: [unknown, HistorySummary[]]
  historySave: [Pick<HistorySummary, 'id' | 'title' | 'date' | 'preview'> & { payload: string }, HistorySummary]
  historyLoad: [{ id: string }, string]
  historyDelete: [{ id: string }, true]
  copy: [{ text: string }, true]
  paste: [unknown, string]
  save: [{ name: string; text: string }, boolean]
  suggest: [{ text: string; kind: ItemKind }, string]
  begin: [{ id: string; size: number }, true]
  chunk: [{ id: string; data: string }, true]
  transcribe: [{ id: string }, Transcript]
  attach: [{ id: string }, { audioId: string; duration: number }]
  discardAudio: [{ keep: string[] }, true]
  playback: [{ id: string; op: 'play' | 'pause' | 'stop' | 'seek'; seconds?: number }, true]
  cancel: [{ id: string }, true]
}

export interface MacBridge {
  postMessage<K extends keyof MacCommands>(message: { action: K } & MacCommands[K][0]): Promise<MacCommands[K][1]>
}

type MacWindow = Window & { webkit?: { messageHandlers?: { itog?: MacBridge } } }
export const mac = typeof window === 'undefined' ? undefined : (window as MacWindow).webkit?.messageHandlers?.itog

// WebKit can wrap the native rejection string in an Error.
export function errorCode(reason: unknown) {
  return typeof reason === 'string' ? reason : reason instanceof Error ? reason.message : ''
}
