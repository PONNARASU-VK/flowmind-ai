import { useState, useEffect, useCallback, useRef } from 'react'
import { useSpace } from '../Space'
import { Alert, Busy } from './UI'

// Each accepted plan is also a revision signal from this user's other tabs.
export function useRecords(url) {
  const { request, tasks } = useSpace()
  const [state, setState] = useState({})
  const serial = useRef(0)
  const load = useCallback(async () => {
    const revision = ++serial.current
    try {
      const data = await request(url)
      if (revision === serial.current) setState({ url, data })
    } catch (e) {
      if (revision === serial.current) setState({ url, error: e.message })
    }
  }, [url, request])
  useEffect(() => {
    load()
    return () => {
      serial.current++
    }
  }, [load, tasks])
  const data = state.url === url ? state.data : null
  const status =
    state.url === url && state.error ? (
      <div className="between wrap">
        <Alert>{state.error}</Alert>
        <button className="secondary" onClick={load}>
          Retry
        </button>
      </div>
    ) : !data ? (
      <div className="empty">
        <Busy />
      </div>
    ) : null
  return { data, status, load }
}
export function duration(ms) {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  const h = Math.floor(seconds / 3600),
    m = Math.floor(seconds / 60) % 60,
    s = seconds % 60
  return h ? h + 'h ' + m + 'm' : m ? m + 'm' + (s ? ' ' + s + 's' : '') : s ? s + 's' : '0m'
}
export function Meter({ title, done, total, detail, label }) {
  return (
    <div className="pm-meter">
      <div className="between">
        <b>{title}</b>
        <small>{detail ?? done + ' of ' + total}</small>
      </div>
      <progress
        aria-label={label || (typeof title === 'string' ? title : 'Progress')}
        value={done}
        max={total || 1}
      />
    </div>
  )
}
