import { Route, Routes } from 'react-router-dom'
import { useEffect, useState } from 'react'
import { Login } from '../../components/Login'
import { getSession, onSessionChange, setSession } from '../../lib/api'
import { AuditPage } from './AuditPage'
import { DataPage } from './DataPage'
import { HelpPage } from './HelpPage'
import { Overview } from './Overview'
import { ReportsPage } from './ReportsPage'
import { SchedulesPage } from './SchedulesPage'
import { Shell } from './Shell'

export default function Engineer() {
  const [authed, setAuthed] = useState(getSession()?.role === 'engineer')
  useEffect(() => onSessionChange(() => setAuthed(getSession()?.role === 'engineer')), [])
  if (!authed) return <Login role="engineer" hint="Demo credentials: engineer / jalsamata-demo" onDone={() => setAuthed(true)} />
  return (
    <Shell onLogout={() => { setSession(null); setAuthed(false) }}>
      <Routes>
        <Route index element={<Overview />} />
        <Route path="reports" element={<ReportsPage />} />
        <Route path="schedules" element={<SchedulesPage />} />
        <Route path="audit" element={<AuditPage />} />
        <Route path="data" element={<DataPage />} />
        <Route path="help" element={<HelpPage />} />
        <Route path="*" element={<Overview />} />
      </Routes>
    </Shell>
  )
}
