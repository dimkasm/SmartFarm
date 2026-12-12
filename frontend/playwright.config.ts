import { defineConfig } from '@playwright/test'

const baseURL = 'http://127.0.0.1:5191'

export default defineConfig({
  testDir: './tests',
  use: {
    baseURL,
    channel: process.env.PLAYWRIGHT_CHROME_CHANNEL,
    trace: 'retain-on-failure',
  },
  webServer: {
    command: 'npm run dev -- --host 127.0.0.1 --port 5191 --strictPort --bypass-lock',
    url: baseURL,
    env: { VITE_DATA_SOURCE: 'api' },
  },
})
