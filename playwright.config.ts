import { defineConfig } from '@playwright/test'

const preview = process.env.ITOG_PREVIEW === '1'
const baseURL = preview ? 'http://127.0.0.1:4187' : 'http://127.0.0.1:5187'

export default defineConfig({
  testDir: './tests/e2e',
  testMatch: '**/*.spec.ts',
  use: { baseURL },
  webServer: {
    command: preview ? 'npm run preview' : 'npm run dev',
    url: baseURL,
    reuseExistingServer: true,
  },
})
