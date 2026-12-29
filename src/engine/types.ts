export interface MeetingInput {
  /** One or two plain-text sources, in input order. */
  materials: string[]
  /** ISO calendar date (YYYY-MM-DD), never assumed from the system clock. */
  date?: string
}

export interface Source {
  /** Zero-based index in MeetingInput.materials. */
  material: number
  /** One-based line number, including blank lines. */
  line: number
  speaker?: string
  at?: string
  /** Original unedited content, without the parsed speaker and timestamp. */
  text: string
}

export type ItemKind = 'decision' | 'task' | 'question'

export interface Conflict {
  /** Include as a separate question until a choice is made. */
  question: string
  /** The generated wording for each deadline. Keep manual edits when choosing a variant. */
  options: { label: string; text: string }[]
  /** Original tasks to display instead if the sources refer to different actions. */
  split: ReviewItem[]
}

export interface ReviewItem {
  id: string
  kind: ItemKind
  /** Message text without links, highlights or source labels. */
  text: string
  sources: Source[]
  links: string[]
  conflict?: Conflict
  /** Only kind and text enter the protocol before a user confirms a variant. */
  review?: {
    type: 'cancel' | 'time' | 'owner'
    summary: string
    options: { label: string; kind: ItemKind; text: string }[]
  }
  /** Optional context that should not enter the message unless restored. */
  excludedByDefault?: boolean
}
