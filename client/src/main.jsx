import React, { createContext, useEffect, useState, useRef, lazy, Suspense, useCallback } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter, Routes, Route, Navigate, useLocation } from 'react-router-dom'
import { Check, WifiOff } from 'lucide-react'
import { api } from './api'
import { Brand, Busy, Alert } from './components/UI'
import Auth from './pages/Auth'
import './styles/base.css'
import './styles/auth.css'
const Workspace = lazy(() => import('./pages/Workspace'))
export const Session = createContext(null)
function App() {
  const [session, setSession] = useState(null)
  const [error, setError] = useState('')
  const [slow, setSlow] = useState(false)
  const [toast, setToast] = useState('')
  const [online, setOnline] = useState(navigator.onLine)
  const location = useLocation()
  // Logout and session revocation can arrive together through HTTP and
  // Socket.IO. Only one bootstrap may set the replacement cookie and CSRF.
  const bootstrap = useRef(null)
  const refresh = useCallback((clear = false) => {
    if (clear) setSession(null)
    const previous = bootstrap.current
    if (previous && (!clear || previous.clear)) return previous.promise
    const pending = { clear }
    bootstrap.current = pending
    setError('')
    pending.promise = (async () => {
      try {
        if (previous) await previous.promise
        const data = await api('/auth/session')
        if (bootstrap.current === pending) setSession(data)
      } catch (err) {
        if (bootstrap.current === pending) setError(err.message)
      } finally {
        if (bootstrap.current === pending) bootstrap.current = null
      }
    })()
    return pending.promise
  }, [])
  useEffect(() => {
    refresh()
    const clear = () => refresh(true)
    const connected = () => {
      setOnline(true)
      refresh()
    }
    const offline = () => setOnline(false)
    const handlePage = (e) => {
      if (e.persisted) clear()
    }
    window.addEventListener('signed-out', clear)
    window.addEventListener('pageshow', handlePage)
    window.addEventListener('online', connected)
    window.addEventListener('offline', offline)
    return () => {
      window.removeEventListener('signed-out', clear)
      window.removeEventListener('online', connected)
      window.removeEventListener('offline', offline)
      window.removeEventListener('pageshow', handlePage)
    }
  }, [refresh])
  useEffect(() => {
    if (!toast) return
    const timeout = setTimeout(() => setToast(''), 3600)
    return () => clearTimeout(timeout)
  }, [toast])
  useEffect(() => {
    document.title =
      (location.pathname.split('/')[1].replaceAll('-', ' ') || 'Home').replace(/^./, (c) =>
        c.toUpperCase()
      ) + ' · FlowMind AI'
  }, [location.pathname])
  useEffect(() => {
    if (session || error) {
      setSlow(false)
      return
    }
    const t = setTimeout(() => setSlow(true), 1800)
    return () => clearTimeout(t)
  }, [session, error])
  if (!session)
    return (
      <main className="waiting">
        <Brand />
        {error ? (
          <>
            <Alert>{error}</Alert>
            <button className="primary" onClick={() => refresh()}>
              Try again
            </button>
          </>
        ) : (
          <div role="status" className="inline">
            <Busy />
            {slow ? 'Connecting to FlowMind. The server may be waking up…' : 'Opening FlowMind…'}
          </div>
        )}
      </main>
    )
  const user = session.user
  return (
    <Session.Provider
      value={{
        ...session,
        setSession,
        refresh,
        notify: setToast,
        setUser: (u) => setSession((s) => ({ ...s, user: u })),
      }}
    >
      {!online && (
        <div className="offline" role="status">
          <WifiOff size={15} /> You’re offline. Changes can’t be saved.
        </div>
      )}
      <Suspense
        fallback={
          <div className="waiting">
            <Busy />
          </div>
        }
      >
        <Routes>
          {['login', 'register', 'forgot', 'reset', 'verify', 'check-email'].map((mode) => (
            <Route
              key={mode}
              path={'/' + mode}
              element={
                user && !['reset', 'verify'].includes(mode) ? (
                  <Navigate to="/" replace />
                ) : (
                  <Auth key={mode} mode={mode} />
                )
              }
            />
          ))}
          <Route
            path="*"
            element={user ? <Workspace key={user.id} /> : <Navigate to="/login" replace />}
          />
        </Routes>
      </Suspense>
      {toast && (
        <div className="toast" role="status">
          <Check size={19} />
          {toast}
        </div>
      )}
    </Session.Provider>
  )
}
createRoot(document.getElementById('root')).render(
  <BrowserRouter>
    <App />
  </BrowserRouter>
)
