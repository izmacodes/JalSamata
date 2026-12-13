import { defineConfig } from '@playwright/test'

// Assumes the API (port 8000, demo mode) and `vite preview` (port 4173) are running.
// See docs/TEST_PLAN.md. Tests run serially: they share one demo database.
export default defineConfig({
  testDir: './e2e',
  workers: 1,
  timeout: 120_000,
  use: { baseURL: process.env.E2E_BASE_URL ?? 'http://localhost:4173', viewport: { width: 1440, height: 1000 } },
  reporter: [['list']],
})
