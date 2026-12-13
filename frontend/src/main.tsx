import { StrictMode, Suspense, lazy } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter, Route, Routes } from 'react-router-dom'
import './index.css'
import Home from './pages/Home'
import { registerSW } from './lib/sw'

// Code-split: the resident page must stay tiny on low-end phones.
const Resident = lazy(() => import('./pages/resident/Resident'))
const Valveman = lazy(() => import('./pages/valveman/Valveman'))
const ValvemanEntry = lazy(() => import('./pages/valveman/Valveman').then((m) => ({ default: m.ValvemanEntry })))
const Engineer = lazy(() => import('./pages/engineer/Engineer'))

registerSW()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <Suspense fallback={<div className="p-6 text-ink-3">Loading…</div>}>
        <Routes>
          <Route path="/" element={<Home />} />
          <Route path="/r/:streetCode" element={<Resident />} />
          <Route path="/valveman" element={<ValvemanEntry />} />
          <Route path="/valveman/:id" element={<Valveman />} />
          <Route path="/engineer/*" element={<Engineer />} />
          <Route path="*" element={<Home />} />
        </Routes>
      </Suspense>
    </BrowserRouter>
  </StrictMode>,
)
