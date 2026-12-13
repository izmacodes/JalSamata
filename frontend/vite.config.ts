import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { createLogger, defineConfig } from 'vite'
import { VitePWA } from 'vite-plugin-pwa'

const API = process.env.JALSAMATA_API ?? 'http://127.0.0.1:8000'
// While the API is starting or restarting, the proxy logs ECONNREFUSED / EPIPE for every
// request; the app retries on its own, so report it once per burst instead of a stack trace each time.
let quietUntil = 0
const quiet = (proxy: { on: (ev: 'error', cb: (err: NodeJS.ErrnoException) => void) => void }) => {
  proxy.on('error', (err) => {
    const now = Date.now()
    if (now > quietUntil) console.warn(`[proxy] API at ${API} not reachable (${err.code ?? err.message}); retrying…`)
    quietUntil = now + 10000
  })
}
// Vite logs a full stack trace for each of those on its own; drop just these transient
// connection errors (the one-line warning above still reports them).
const TRANSIENT = new Set(['ECONNREFUSED', 'ECONNRESET', 'EPIPE'])
const logger = createLogger()
const logError = logger.error.bind(logger)
logger.error = (msg, opts) => {
  const code = (opts?.error as NodeJS.ErrnoException | undefined)?.code
  if (code && TRANSIENT.has(code) && /proxy/.test(msg)) return
  logError(msg, opts)
}

const PROXY = {
  '/api': { target: API, ws: true, changeOrigin: true, configure: quiet },
  '/docs': { target: API, changeOrigin: true },
  '/openapi.json': { target: API, changeOrigin: true },
}

export default defineConfig({
  customLogger: logger,
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      registerType: 'autoUpdate',
      injectRegister: false, // registered explicitly in src/lib/sw.ts
      includeAssets: ['favicon.svg'],
      manifest: {
        name: 'JalSamata Valveman',
        short_name: 'JalSamata',
        description: 'Offline valve route card for water supply operators',
        start_url: '/valveman',
        scope: '/',
        display: 'standalone',
        background_color: '#ffffff',
        theme_color: '#0f2a43',
        icons: [
          { src: '/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: '/icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,mjs,css,html,svg,png,woff2}'],
        maximumFileSizeToCacheInBytes: 4 * 1024 * 1024,
        navigateFallback: '/index.html',
        navigateFallbackDenylist: [/^\/api\//, /^\/docs/, /^\/openapi\.json/, /^\/redoc/],
      },
    }),
  ],
  server: { proxy: PROXY },
  preview: { proxy: PROXY },
})
