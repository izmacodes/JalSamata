import { expect, test, type APIRequestContext } from '@playwright/test'

const SHOTS = process.env.E2E_SHOTS ?? 'test-results/shots'

async function engineerToken(request: APIRequestContext) {
  const r = await request.post('/api/auth/login', { data: { username: 'engineer', password: 'jalsamata-demo' } })
  return (await r.json()).access_token as string
}

test.beforeAll(async ({ request }) => {
  const tok = await engineerToken(request)
  const r = await request.post('/api/demo/reset', { headers: { Authorization: `Bearer ${tok}` }, timeout: 60_000 })
  expect(r.ok()).toBeTruthy()
})

test('resident reports in at most three taps, in Hindi too', async ({ page, request }) => {
  const today = await (await request.get('/api/r/g5/today')).json()
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/r/g5')
  await expect(page.getByText('Hill View Layout Cross 5')).toBeVisible()
  await expect(page.getByText(`${today.window.open}–${today.window.close}`)).toBeVisible() // window from the live schedule
  await page.screenshot({ path: `${SHOTS}/resident-en.png` })
  // tap 1: category, tap 2: tap time -> done
  await page.getByRole('button', { name: 'Low pressure' }).click()
  await page.getByRole('button', { name: /^\d\d:\d\d$/ }).nth(1).click()
  await expect(page.getByText('Thank you! Your report was recorded.')).toBeVisible()
  await expect(page.getByText('1 household reported today')).toBeVisible()
  await page.screenshot({ path: `${SHOTS}/resident-done.png` })
  // same device again -> counted once
  await page.goto('/r/g5')
  await page.getByLabel('Language').selectOption('hi')
  await expect(page.getByText('क्या आज आपके नल में पानी आया?')).toBeVisible()
  await page.getByRole('button', { name: 'पानी नहीं आया' }).click() // one tap for "no water"
  await expect(page.getByText('आप आज पहले ही बता चुके हैं। इसे एक ही बार गिना जाएगा।')).toBeVisible()
  await page.screenshot({ path: `${SHOTS}/resident-hi.png` })
})

test('engineer console: optimize, activate, live report within 2 s', async ({ page, request }) => {
  await page.goto('/engineer')
  await page.getByLabel('Username').fill('engineer')
  await page.getByLabel('Password').fill('jalsamata-demo')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page.getByText('Weighted Jain J_w')).toBeVisible()
  await expect(page.locator('canvas.maplibregl-canvas')).toBeVisible()
  await expect(page.getByText('Live', { exact: true })).toBeVisible({ timeout: 10_000 })
  await page.screenshot({ path: `${SHOTS}/engineer-initial.png`, fullPage: true })

  await page.getByRole('button', { name: 'Optimize schedule' }).click()
  await expect(page.getByText(/Draft schedule #\d+/)).toBeVisible({ timeout: 60_000 })
  await page.screenshot({ path: `${SHOTS}/engineer-draft.png`, fullPage: true })
  await page.getByRole('button', { name: 'Activate & send routes to valvemen' }).click()
  await expect(page.getByText(/is live\. Routes sent/)).toBeVisible({ timeout: 20_000 })

  // a resident report submitted elsewhere shows up on the console
  const t0 = Date.now()
  await request.post('/api/reports', { data: { street_code: 'h3', category: 'no_water', device_token: 'e2e-console-latency-0001' } })
  await expect(page.getByText(/New report · H3 · no water/)).toBeVisible({ timeout: 2000 })
  console.log(`report visible on console after ${Date.now() - t0} ms`)
  await page.screenshot({ path: `${SHOTS}/engineer-live.png`, fullPage: true })
})

test('valveman route card works offline and syncs after reconnection', async ({ page, context, request }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/valveman')
  await page.getByLabel('Valveman ID').fill('vm1')
  await page.getByLabel('PIN').fill('1111')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page.getByText(/Step 1 of \d+/)).toBeVisible()
  // let the service worker take control so the app shell is cached
  await page.evaluate(async () => { await navigator.serviceWorker.ready })
  await page.reload()
  await expect(page.getByText(/Step 1 of \d+/)).toBeVisible()
  expect(await page.evaluate(() => !!navigator.serviceWorker.controller)).toBeTruthy()
  const firstValve = (await page.locator('main .text-5xl').first().textContent())?.trim()
  await page.screenshot({ path: `${SHOTS}/valveman-online.png` })

  // airplane mode: reload from service worker + IndexedDB, then operate
  await context.setOffline(true)
  await page.reload()
  await expect(page.getByText('Offline')).toBeVisible()
  await expect(page.getByText(/Showing saved route/)).toBeVisible()
  await expect(page.locator('main .text-5xl').first()).toHaveText(firstValve!)
  await page.getByRole('button', { name: '✓ Done' }).click()
  await expect(page.getByText('1 to sync')).toBeVisible()
  await expect(page.getByText(/Step 2 of \d+/)).toBeVisible()
  await page.getByRole('button', { name: 'Can’t do' }).click()
  await page.getByRole('button', { name: 'Valve stuck' }).click()
  await expect(page.getByText('2 to sync')).toBeVisible()
  await page.screenshot({ path: `${SHOTS}/valveman-offline.png` })

  // reconnect: queue replays automatically
  await context.setOffline(false)
  await page.evaluate(() => window.dispatchEvent(new Event('online')))
  await expect(page.getByText(/to sync/)).toHaveCount(0, { timeout: 15_000 })
  const tok = await engineerToken(request)
  const st = await (await request.get('/api/networks/1/state', { headers: { Authorization: `Bearer ${tok}` } })).json()
  const statuses = st.events.map((e: { status: string }) => e.status)
  expect(statuses.filter((s: string) => s === 'done').length).toBeGreaterThanOrEqual(1)
  expect(statuses.filter((s: string) => s === 'cant_do').length).toBeGreaterThanOrEqual(1)
  await page.screenshot({ path: `${SHOTS}/valveman-synced.png` })
})

test('real-location network: switch to Saptapur, Dharwad, satellite basemap, profile and provenance', async ({ page }) => {
  await page.goto('/engineer')
  await page.getByLabel('Username').fill('engineer')
  await page.getByLabel('Password').fill('jalsamata-demo')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page.getByText('Weighted Jain J_w')).toBeVisible()
  await expect(page.getByText('SYNTHETIC DATA')).toBeVisible()
  await page.getByLabel('Network').selectOption({ label: 'Saptapur, Dharwad' })
  await expect(page.getByText('REAL STREETS · INFERRED PIPES')).toBeVisible({ timeout: 20_000 })
  await expect(page.getByText('of 119 streets')).toBeVisible()
  // real networks open on satellite imagery; the synthetic one does not
  await expect(page.getByRole('radio', { name: 'Satellite' })).toHaveAttribute('aria-checked', 'true')
  await expect(page.getByText('Terrain & hydraulic grade — source to street')).toBeVisible()
  await expect(page.getByText(/Ground \(SRTM\)/)).toBeVisible({ timeout: 15_000 })
  await page.getByRole('radio', { name: 'elevation' }).click()
  await expect(page.getByText('Ground elevation (SRTM 30 m)')).toBeVisible()
  await page.getByRole('link', { name: 'Data & methods' }).click()
  await expect(page.getByText('© OpenStreetMap contributors · licence ODbL 1.0')).toBeVisible()
  await expect(page.getByText('Inferred / assumed (not real data)')).toBeVisible()
  await page.screenshot({ path: `${SHOTS}/engineer-real.png`, fullPage: true })
  // the choice persists across reloads
  await page.reload()
  await expect(page.getByText('REAL STREETS · INFERRED PIPES')).toBeVisible({ timeout: 20_000 })
})

test('console shell: search, notifications, reports table, schedules, audit, help', async ({ page, request }) => {
  await page.goto('/engineer')
  await page.getByLabel('Username').fill('engineer')
  await page.getByLabel('Password').fill('jalsamata-demo')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await page.getByLabel('Network').selectOption({ label: 'Demo Ward 7' })
  await expect(page.getByText('SYNTHETIC DATA')).toBeVisible({ timeout: 20_000 })
  await expect(page.getByText('Live', { exact: true })).toBeVisible({ timeout: 10_000 })

  // global search focuses the map on a street (keyboard shortcut "/")
  await page.keyboard.press('/')
  await page.keyboard.type('Hill View Layout Cross 5')
  await expect(page.getByRole('listbox').getByRole('option', { name: /Hill View Layout Cross 5/ })).toBeVisible()
  await page.keyboard.press('Enter')
  await expect(page.locator('.maplibregl-marker', { hasText: 'Hill View Layout Cross 5' })).toBeVisible()

  // a live report becomes a notification
  await request.post('/api/reports', { data: { street_code: 'c2', category: 'no_water', device_token: 'e2e-shell-notification-01' } })
  await expect(page.getByRole('button', { name: /Notifications, \d+ unread/ })).toBeVisible({ timeout: 3000 })
  await page.getByRole('button', { name: /Notifications/ }).click()
  await page.getByRole('button', { name: /Report · C2/ }).first().click()
  await expect(page).toHaveURL(/\/engineer\/reports$/)

  // reports: filter, sort, detail drawer, CSV download
  await expect(page.getByRole('heading', { name: 'Resident reports', level: 2 })).toBeVisible()
  await page.getByLabel('Search reports').fill('c2')
  await expect(page.locator('tbody tr').first()).toContainText('C2')
  await page.getByLabel('Category').selectOption('no_water')
  await page.getByRole('button', { name: /Trust/ }).click()
  await page.locator('tbody tr').first().click()
  await expect(page.getByRole('dialog')).toContainText('Trust engine reasoning')
  await page.getByRole('dialog').getByRole('button', { name: 'Close' }).click()
  const dl = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Export CSV' }).click()
  expect((await dl).suggestedFilename()).toMatch(/^jalsamata-reports-.*\.csv$/)

  // schedules: detail with valve windows and CSV
  await page.getByRole('link', { name: 'Schedules' }).click()
  await expect(page.getByText('Valve windows')).toBeVisible()
  await expect(page.locator('tbody tr').first()).toBeVisible()

  // audit log shows the report and login entries and is searchable
  await page.getByRole('link', { name: 'Audit log' }).click()
  await page.getByLabel('Search audit log').fill('auth.login')
  await expect(page.locator('tbody tr').first()).toContainText('auth.login')

  await page.getByRole('link', { name: 'Help' }).click()
  await expect(page.getByText('A supply day in six steps')).toBeVisible()
  await page.screenshot({ path: `${SHOTS}/engineer-help.png`, fullPage: true })

  // user menu: sign out returns to the login screen
  await page.getByRole('button', { name: 'Account menu' }).click()
  await page.getByRole('menuitem', { name: 'Sign out' }).click()
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible()
})
