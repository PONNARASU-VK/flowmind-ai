import { defineConfig } from '@playwright/test'
import { existsSync } from 'node:fs'
const baseURL = 'http://127.0.0.1:3178'
export default defineConfig({
  testDir: './tests',
  timeout: 30000,
  workers: 1,
  use: {
    baseURL,
    actionTimeout: 6000,
    viewport: { width: 1440, height: 960 },
    launchOptions: existsSync('/usr/bin/chromium') ? { executablePath: '/usr/bin/chromium' } : {},
  },
  webServer: {
    command: 'node --import ./tests/siteverify.js server/src/main.js',
    url: baseURL + '/api/ready',
    timeout: 60000,
    env: {
      NODE_ENV: 'test',
      PORT: '3178',
      FRONTEND_URL: baseURL,
      CODEX_PREVIEW_HOST: '',
      TURNSTILE_SITE_KEY: 'offline-site',
      TURNSTILE_SECRET_KEY: 'offline-secret',
    },
    gracefulShutdown: { signal: 'SIGTERM', timeout: 5000 },
  },
})
