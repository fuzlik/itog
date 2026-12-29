import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { localRecording } from './server/recording.ts'
import { localAssistant } from './server/localAssistant.ts'

// Never reuse a previous entry page or individual development modules after a restart.
const headers = { 'Cache-Control': 'no-store', 'X-Itog-App': 'local' }

export default defineConfig({
  plugins: [react(), localAssistant(), localRecording()],
  server: {
    headers,
    cors: false,
    watch: { ignored: ['**/local-data/**', '**/meetings/**'] },
    fs: { deny: ['.env', '.env.*', '*.{crt,pem,key}', '**/.git/**', '**/local-data/**', '**/meetings/**', '**/secrets/**'] },
  },
  preview: { headers, cors: false },
})
