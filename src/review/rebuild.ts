import type { ReviewItem, Source } from '../engine/types.ts'
import { activeRows, createRow, type Row } from './message.ts'

export interface RevisionChoice {
  previous: Row
  /** An undefined target means the original item no longer has a unique counterpart. */
  target?: number
}

export interface Rebuild {
  rows: Row[]
  choices: RevisionChoice[]
}

function clean(s: string) {
  return s.trim().replace(/\s+/gu, ' ')
}

function sourceKey(source: Source) {
  return JSON.stringify([source.material, source.at, source.speaker, clean(source.text)])
}

// Reordering lines should update the quotes and playback positions. A matching
// line number alone says nothing about whether the original promise still holds.
function identity(item: ReviewItem): string {
  return JSON.stringify([
    item.kind, clean(item.text), item.links, !!item.excludedByDefault, item.sources.map(sourceKey),
    item.review, item.conflict?.question, item.conflict?.options, item.conflict?.split.map(identity),
  ])
}

function hasChanges(row: Row): boolean {
  return !!(row.draft || row.separated || row.versions.length > 1 || row.parts?.some(hasChanges) ||
    !!row.excluded !== !!row.item.excludedByDefault)
}

function rebase(row: Row, item: ReviewItem): Row {
  return { ...row, item, parts: row.parts?.map((part, i) => rebase(part, item.conflict?.split[i] ?? part.item)) }
}

function addIndex(map: Map<string, number>, key: string, index: number) {
  map.set(key, map.has(key) ? -1 : index)
}

// A weaker match is only a suggestion in the comparison dialog. Never apply
// edited names, dates or exclusions to a changed statement without a choice.
function anchors(item: ReviewItem) {
  return item.sources.flatMap(source => {
    const topic = clean(source.text).replace(/\d+(?::\d+)?/gu, '#')
    const keys = [sourceKey(source), JSON.stringify(['time', source.material, source.speaker, source.at, topic])]
    // A changed speaker or name can still refer to the same action. Only use
    // this as a possible pair when the predicate is sufficiently distinctive.
    const action = source.speaker ? topic : topic.replace(/^[А-ЯЁ][а-яё-]+\s+/u, '')
    if ((action.match(/[а-яё]{3,}/giu) ?? []).length >= 2) {
      keys.push(JSON.stringify(['action', source.material, source.at, action]))
    }
    return keys
  })
}

export function prepareRebuild(previous: Row[], items: ReviewItem[]): Rebuild {
  const rows = items.map(createRow)
  if (!previous.length) return { rows, choices: [] }
  const choices: RevisionChoice[] = []
  const exact = new Map<string, number>()
  const related = new Map<string, number>()
  const paired = new Set<number>()
  const unmatched: Row[] = []
  items.forEach((item, index) => {
    addIndex(exact, identity(item), index)
    for (const key of new Set(anchors(item))) addIndex(related, key, index)
  })
  for (const row of previous) {
    if (row.added) {
      rows.push(row)
      continue
    }
    const index = exact.get(identity(row.item))
    if (index !== undefined && index >= 0 && !paired.has(index)) {
      if (hasChanges(row)) rows[index] = rebase(row, items[index])
      paired.add(index)
    } else if (hasChanges(row)) {
      unmatched.push(row)
    }
  }
  for (const row of unmatched) {
    const matches = new Set<number>()
    for (const key of anchors(row.item)) {
      const index = related.get(key)
      if (index !== undefined && index >= 0 && !paired.has(index)) matches.add(index)
    }
    const target = matches.size === 1 ? [...matches][0] : undefined
    if (target !== undefined) paired.add(target)
    // An excluded line already missing from the new result needs no action.
    if (target === undefined && row.excluded && row.versions.length === 1 && !row.draft) continue
    choices.push({ previous: row, target })
  }
  return { rows, choices }
}

export function applyRebuild(plan: Rebuild, keep: ReadonlySet<number>): Row[] {
  let nextId = plan.rows.reduce((max, row) => row.added ? Math.max(max, Number(row.item.id) || 0) : max, 0)
  const rows = [...plan.rows]
  const removed = new Set<number>()
  plan.choices.forEach(({ previous, target }, i) => {
    if (!keep.has(i)) return
    if (target !== undefined && !previous.separated) {
      const fresh = rows[target]
      // The previous wording is the user's, not a quotation from the new material.
      rows[target] = {
        ...fresh, excluded: !!previous.excluded, draft: previous.draft,
        versions: [{ ...previous.versions[0], checked: true }, ...fresh.versions],
      }
    } else {
      if (target !== undefined) removed.add(target)
      for (const row of activeRows([previous])) {
        if (row.excluded && row.versions.length === 1 && !row.draft) continue
        rows.push({ added: true, draft: row.draft, versions: row.versions, excluded: row.excluded,
          item: { id: String(++nextId), text: '', kind: row.versions[0].kind, sources: [], links: row.item.links } })
      }
    }
  })
  return rows.filter((_, index) => !removed.has(index))
}
