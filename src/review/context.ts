import type { ReviewItem, Source } from '../engine/types.ts'
import { durationLabel, type Recording } from '../input/draft.ts'

const day = new Intl.DateTimeFormat('ru-RU', { timeZone: 'UTC', day: 'numeric', month: 'long' })

export function meetingDetails(labels: string[], recordings: (Recording | undefined)[], date: string) {
  const sources = labels.map((label, index) => recordings[index] ? 'Запись' : label)
  const audio = recordings.filter((item): item is Recording => !!item)
  const materialNames = audio.length === 2 ? ['Запись 1', 'Запись 2'] : sources
  const description = audio.length === 2 ? 'Две записи'
    : sources.map((label, index) => index ? label.toLowerCase() : label).join(' и ')
  // Native audio controls display whole seconds, truncating any fraction.
  const metadata = [
    date ? day.format(new Date(date + 'T00:00:00Z')) : '',
    audio.length === 1 ? durationLabel(Math.floor(audio[0].duration)) : '',
    description,
  ].filter(Boolean)
  return { materialNames, metadata }
}

// A decision may include earlier suggestions as evidence. Prefer its actual confirmation.
export function primarySource(item: ReviewItem): Source | undefined {
  const timed = item.sources.filter(source => source.at)
  if (item.kind === 'decision') {
    const confirmation = timed.find(source => /^(?:решили|решено|договорились|согласовали|утвердили)/iu.test(source.text))
    if (confirmation) return confirmation
  }
  return timed[0] ?? item.sources[0]
}

export function optionSource(item: ReviewItem, index: number, labels: string[]) {
  const source = item.conflict?.split[index]?.sources[0]
  if (!source) return ''
  const sameMaterial = item.conflict?.split.every(part => part.sources[0]?.material === source.material)
  if (sameMaterial) return source.at || 'строка ' + source.line
  return labels[source.material]?.toLowerCase() ?? ''
}
