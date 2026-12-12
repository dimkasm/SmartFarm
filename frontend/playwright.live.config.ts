import { defineConfig } from '@playwright/test'

const baseURL = process.env.SMARTFARM_E2E_URL ?? 'http://127.0.0.1:8000'
const url = new URL(baseURL)
if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || !['http:', 'https:'].includes(url.protocol)
  || url.username || url.password) {
  throw new Error('SMARTFARM_E2E_URL должен указывать на локальный SmartFarm.')
}

export default defineConfig({
  testDir: './tests',
  testMatch: '**/*.live.ts',
  outputDir: './test-results-live',
  workers: 1,
  use: {
    baseURL,
    channel: process.env.PLAYWRIGHT_CHROME_CHANNEL,
    trace: 'off',
    video: 'off',
    screenshot: 'off',
  },
})
