// Optional artwork regeneration: node --experimental-strip-types scripts/render-prism.ts
// The app ships with these textures so a window resize never blocks on pixel generation.
import { execFileSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

type Stop = [number, string]
const darkStops: Stop[] = [
  [-1, '#101013'], [-.44, '#151326'], [-.3, '#201855'], [-.19, '#3824ad'], [-.105, '#5636fd'],
  [-.052, '#9b69fc'], [-.020, '#ffb0ac'], [.001, '#fff6d5'], [.016, '#ffc586'], [.055, '#fc6964'],
  [.146, '#cd3264'], [.28, '#442056'], [.49, '#130e28'], [.8, '#101013'],
]
const lightStops: Stop[] = [
  [-1, '#f8f8fa'], [-.49, '#e9edf8'], [-.32, '#c6caff'], [-.21, '#96acff'], [-.112, '#626afe'],
  [-.042, '#b191ff'], [-.012, '#ffd3c4'], [.006, '#fff9de'], [.040, '#ffbc84'], [.106, '#ff746d'],
  [.22, '#ff889e'], [.38, '#b3a5fa'], [.58, '#ebedfe'], [.89, '#f8f8fa'],
]

const clamp = (v: number) => Math.max(0, Math.min(1, v))
const ease = (v: number) => v * v * (3 - 2 * v)
const step = (a: number, b: number, v: number) => ease(clamp((v - a) / (b - a)))
const rgb = (hex: string) => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16))
const size = 2048

// Sample the colours once per palette, independently of the size of the canvas.
function palette(stops: Stop[]) {
  const table = new Uint8ClampedArray(size * 3)
  const ramps = stops.map(([position, hex]) => [position, rgb(hex)] as const)
  let k = 0
  for (let i = 0; i < size; i++) {
    const u = i / size * 2 - 1
    while (k < ramps.length - 2 && ramps[k + 1][0] < u) k++
    const [a, c] = ramps[k], [b, d] = ramps[k + 1]
    const f = clamp((u - a) / (b - a))
    for (let j = 0; j < 3; j++) table[i * 3 + j] = c[j] + (d[j] - c[j]) * (.44 * ease(f) + .56 * f)
  }
  return table
}

function render(w: number, h: number, mobile: boolean, dark: boolean) {
  const pixels = new Uint8ClampedArray(w * h * 3)
  const stops = dark ? darkStops : lightStops
  const base = rgb(stops[0][1])
  const table = palette(stops)

  // Distance to the curved highlight selects a colour. Seeded grain stays still.
  let seed = 72599
  for (let x = 0; x < w; x++) {
    const a = x / w
    const center = mobile ? 1.06 - .18 * a - .31 * a * a : 1.04 - .105 * a - .79 * a * a + .023 * Math.sin(10.3 * a + .6)
    const spread = mobile ? .58 : .57 + .59 * a
    const ridgeScale = step(.02, .46, a) * .025
    const mobileFade = .48 + .52 * step(.04, .9, a)
    for (let y = 0; y < h; y++) {
      const b = y / h
      const distance = (b - center) / spread
      const weight = mobile ? step(.38, .93, b) * mobileFade : step(.135, 1, a + .165 * b) * step(.026, .32, b + .06 * a)
      const ridge = ridgeScale * step(.36, 1, b) * Math.sin(14 * a - 4 * b)
      const p = Math.min(size - 1, Math.floor(clamp(.5 + (distance + ridge) * .5) * size)) * 3
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      const grain = ((seed >>> 8) / 16777216 - .5) * 8 * (.36 + 3.1 * weight)
      const start = (y * w + x) * 3
      for (let j = 0; j < 3; j++) pixels[start + j] = base[j] + weight * (table[p + j] - base[j]) + grain
    }
  }
  return Buffer.concat([Buffer.from(`P6\n${w} ${h}\n255\n`), Buffer.from(pixels.buffer)])
}

const directory = fileURLToPath(new URL('../public/prism/', import.meta.url))
mkdirSync(directory, { recursive: true })
for (const mobile of [false, true]) {
  for (const dark of [false, true]) {
    const name = (dark ? 'dark' : 'light') + (mobile ? '-portrait' : '') + '.webp'
    const input = render(mobile ? 840 : 1600, mobile ? 1500 : 1120, mobile, dark)
    execFileSync('cwebp', ['-quiet', '-q', '94', '-m', '5', '-o', directory + name, '--', '-'], { input })
  }
}
