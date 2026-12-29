import { build } from 'vite'
import react from '@vitejs/plugin-react'
import { copyFile, readFile } from 'node:fs/promises'
import { resolve } from 'node:path'

const outDir = resolve('build/mac-web')
// WebKit blocks a CSS mask loaded from a second file: origin.
const mark = await readFile('public/itog.svg', 'base64')
// A classic script and local styles work on file: with WebKit's default origin policy.
await build({
  configFile: false,
  plugins: [react()],
  base: './',
  experimental: {
    renderBuiltUrl(file, { hostType }) {
      if (hostType === 'css' && file === 'itog.svg') return 'data:image/svg+xml;base64,' + mark
      return { relative: true }
    },
  },
  resolve: { alias: { './browserWorker.ts': resolve('mac/worker.ts') } },
  define: { 'process.env.NODE_ENV': JSON.stringify('production') },
  build: {
    outDir,
    assetsDir: '',
    emptyOutDir: true,
    target: 'safari17',
    lib: {
      entry: 'src/main.tsx',
      formats: ['iife'],
      fileName: () => 'itog.js',
      cssFileName: 'itog',
      name: 'Itog',
    },
  },
})
await copyFile('mac/index.html', resolve(outDir, 'index.html'))
