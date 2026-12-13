import { defineConfig } from '@playwright/test'

const baseURL = 'http://127.0.0.1:5192'

export default defineConfig({
  testDir: './tests',
  testMatch: '**/*.demo.ts',
  outputDir: './test-results-demo',
  use: { baseURL, channel: process.env.PLAYWRIGHT_CHROME_CHANNEL },
  webServer: {
    command: 'npm run dev -- --host 127.0.0.1 --port 5192 --strictPort --bypass-lock',
    url: baseURL,
    env: { VITE_DATA_SOURCE: 'demo' },
  },
})
