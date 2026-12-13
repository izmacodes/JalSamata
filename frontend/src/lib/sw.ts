// Service worker registration (Workbox via vite-plugin-pwa). Precaches the app shell
// so the valveman card and resident page open without a network connection.
import { registerSW as register } from 'virtual:pwa-register'

export function registerSW() {
  if (!('serviceWorker' in navigator) || import.meta.env.DEV) return
  register({ immediate: true })
}
