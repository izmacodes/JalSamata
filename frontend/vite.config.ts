import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { VitePWA } from 'vite-plugin-pwa'

const API = process.env.JALSAMATA_API ?? 'http://127.0.0.1:8000'
const PROXY = {
  '/api': { target: API, ws: true, changeOrigin: true },
  '/docs': { target: API, changeOrigin: true },
  '/openapi.json': { target: API, changeOrigin: true },
}

export default defineConfig({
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
