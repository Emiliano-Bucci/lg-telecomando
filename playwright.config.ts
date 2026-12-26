import { defineConfig } from '@playwright/test'

const port = Number(process.env.E2E_PORT ?? 1421)

// Uses the Google Chrome already installed on this machine: no browser download.
export default defineConfig({
  testDir: 'e2e',
  fullyParallel: true,
  use: { channel: 'chrome', baseURL: `http://localhost:${port}`, viewport: { width: 412, height: 915 }, hasTouch: true, colorScheme: 'dark' },
  webServer: { command: `npm run build:simulata && npx vite preview --outDir dist-simulata --port ${port} --strictPort`, url: `http://localhost:${port}`, reuseExistingServer: false, timeout: 120_000 },
})
