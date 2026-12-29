import { memo, useMemo } from 'react'
import { parseSources } from '../engine/source.ts'
import type { QuoteTime } from './Playback.tsx'

interface TranscriptProps {
  materials: string[]
  labels: string[]
  quoteTime: QuoteTime
}

const groupSize = 32

export default memo(function Transcript({ materials, labels, quoteTime }: TranscriptProps) {
  // Keep the entire source searchable. WebKit only needs to lay out the groups
  // near the viewport, even for hours of recorded speech.
  const groups = useMemo(() => {
    const lines = parseSources({ materials })
    return materials.map((_, index) => {
      const source = lines.filter(line => line.material === index)
      return Array.from({ length: Math.ceil(source.length / groupSize) },
        (_, start) => source.slice(start * groupSize, (start + 1) * groupSize))
    })
  }, [materials])
  return <div className="rv-transcript">
    {groups.map((chunks, index) => (
      <section key={index} aria-label={labels[index]}>
        {materials.length > 1 && <h2>{labels[index]}</h2>}
        {chunks.map(lines => (
          <div className="rv-lines" key={lines[0].line} style={{ containIntrinsicBlockSize: 'auto ' + (lines.length * 56) + 'px' }}>
            {lines.map(source => (
              <p key={source.line}>
                <b>{quoteTime(source)}</b>
                <span>{source.speaker && <strong>{source.speaker}</strong>}{source.text}</span>
              </p>
            ))}
          </div>
        ))}
      </section>
    ))}
  </div>
})
